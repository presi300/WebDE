//! Windows drawn on the GPU, for Vulkan's video encoder (vulkan.rs) without a
//! detour through memory. The encoder only takes images of its own, not the
//! buffers windows are drawn into (`gpu::Targets`): each is taken into Vulkan,
//! a shader (nv12.wgsl) converts its colours into a buffer, and that's copied
//! into the encoder's image, as FFmpeg does with pixels from memory. So it asks
//! nothing of the driver but what desktops need anyway.
//!
//! It's all done on the encoder's thread, on the device FFmpeg opened for this
//! encoder alone: nothing else uses its queues meanwhile.

use std::ffi::CStr;
use std::os::fd::{AsRawFd, IntoRawFd};

use ash::vk;
use ffmpeg_sys_next as ff;
use smithay::backend::allocator::dmabuf::Dmabuf;
use smithay::backend::allocator::{Buffer, Fourcc};

use super::video::inode;

/// The GPU takes under a millisecond for it, more with a game running; beyond
/// this it hangs.
const TIMEOUT_NS: u64 = 1_000_000_000;

/// What the shader is told (`Params` there).
const PARAMS: u32 = 16;

/// Pixels a run of the shader's group covers.
const GROUP: (u32, u32) = (32, 16);

pub struct Converter {
    device: ash::Device,
    instance: ash::Instance,
    memory_fd: ash::khr::external_memory_fd::Device,
    gpu: vk::PhysicalDevice,
    memory: vk::PhysicalDeviceMemoryProperties,
    queue: vk::Queue,
    family: u32,
    /// The queue family that buffers from outside Vulkan come from.
    outside: u32,
    /// The video's size.
    size: (u32, u32),
    /// Rows in `nv12` are this long, in bytes.
    stride: u32,
    // (Null until made, for `Drop`.)
    sampler: vk::Sampler,
    set_layout: vk::DescriptorSetLayout,
    layout: vk::PipelineLayout,
    shader: vk::ShaderModule,
    pipeline: vk::Pipeline,
    descriptors: vk::DescriptorPool,
    set: vk::DescriptorSet,
    commands: vk::CommandPool,
    command: vk::CommandBuffer,
    fence: vk::Fence,
    nv12: vk::Buffer,
    nv12_memory: vk::DeviceMemory,
}

/// A window's buffer in Vulkan, for one frame.
#[derive(Default)]
struct Taken {
    image: vk::Image,
    memory: vk::DeviceMemory,
    view: vk::ImageView,
}

fn failed(what: &'static str) -> impl Fn(vk::Result) -> String {
    move |e| format!("{what}: {e}")
}

const COLOUR: vk::ImageSubresourceRange = vk::ImageSubresourceRange { aspect_mask: vk::ImageAspectFlags::COLOR, base_mip_level: 0, level_count: 1, base_array_layer: 0, layer_count: 1 };

impl Converter {
    /// `device`: a Vulkan device of FFmpeg's, which outlives this. `size`: the
    /// video's (even).
    ///
    /// # Safety
    /// `device` is valid, and nothing else uses it while this does.
    pub unsafe fn new(device: *mut ff::AVBufferRef, size: (u32, u32)) -> Result<Converter, String> {
        // SAFETY: FFmpeg's device context holds valid handles as long as it
        // lives; what's made with them is freed in Drop, also on the error
        // paths, since `c` owns it.
        unsafe {
            let hw = &*((*((*device).data as *mut ff::AVHWDeviceContext)).hwctx as *mut ff::AVVulkanDeviceContext);
            let load = hw.get_proc_addr.ok_or("no Vulkan loader")?;
            // (The same function by both crates' names for its type.)
            let load = std::mem::transmute::<*const (), vk::PFN_vkGetInstanceProcAddr>(load as *const ());
            let instance = ash::Instance::load(&ash::StaticFn { get_instance_proc_addr: load }, vk::Handle::from_raw(hw.inst as usize as u64));
            let device = ash::Device::load(instance.fp_v1_0(), vk::Handle::from_raw(hw.act_dev as usize as u64));
            let gpu: vk::PhysicalDevice = vk::Handle::from_raw(hw.phys_dev as usize as u64);

            let extensions: Vec<&CStr> = (0..hw.nb_enabled_dev_extensions as usize).map(|n| CStr::from_ptr(*hw.enabled_dev_extensions.add(n))).collect();
            for needed in [ash::khr::external_memory_fd::NAME, ash::ext::external_memory_dma_buf::NAME, ash::ext::image_drm_format_modifier::NAME] {
                if !extensions.contains(&needed) {
                    return Err(format!("the driver has no {}", needed.to_string_lossy()));
                }
            }
            let outside = if extensions.contains(&ash::ext::queue_family_foreign::NAME) { vk::QUEUE_FAMILY_FOREIGN_EXT } else { vk::QUEUE_FAMILY_EXTERNAL };

            let families = &hw.qf[..(hw.nb_qf.max(0) as usize).min(hw.qf.len())];
            let family = families.iter().find(|f| f.num > 0 && f.flags & vk::QueueFlags::COMPUTE.as_raw() != 0).ok_or("no queue for shaders")?.idx as u32;
            #[cfg(ffmpeg_queue_flags)]
            let flags = vk::DeviceQueueCreateFlags::from_raw(hw.queue_flags);
            #[cfg(not(ffmpeg_queue_flags))]
            let flags = vk::DeviceQueueCreateFlags::empty();
            let queue = device.get_device_queue2(&vk::DeviceQueueInfo2::default().flags(flags).queue_family_index(family));
            if queue == vk::Queue::null() {
                return Err("no queue for shaders".into());
            }

            let mut c = Converter {
                memory_fd: ash::khr::external_memory_fd::Device::new(&instance, &device),
                memory: instance.get_physical_device_memory_properties(gpu),
                device,
                instance,
                gpu,
                queue,
                family,
                outside,
                size,
                stride: size.0.next_multiple_of(4),
                sampler: Default::default(),
                set_layout: Default::default(),
                layout: Default::default(),
                shader: Default::default(),
                pipeline: Default::default(),
                descriptors: Default::default(),
                set: Default::default(),
                commands: Default::default(),
                command: Default::default(),
                fence: Default::default(),
                nv12: Default::default(),
                nv12_memory: Default::default(),
            };
            c.set_up()?;
            Ok(c)
        }
    }

    unsafe fn set_up(&mut self) -> Result<(), String> {
        // SAFETY: valid handles and complete descriptions; see `new`.
        unsafe {
            let d = &self.device;
            let edge = vk::SamplerAddressMode::CLAMP_TO_EDGE;
            let info = vk::SamplerCreateInfo::default().mag_filter(vk::Filter::LINEAR).min_filter(vk::Filter::LINEAR).address_mode_u(edge).address_mode_v(edge).address_mode_w(edge);
            self.sampler = d.create_sampler(&info, None).map_err(failed("sampler"))?;

            let binding = |n, kind| vk::DescriptorSetLayoutBinding::default().binding(n).descriptor_type(kind).descriptor_count(1).stage_flags(vk::ShaderStageFlags::COMPUTE);
            let kinds = [vk::DescriptorType::SAMPLED_IMAGE, vk::DescriptorType::SAMPLER, vk::DescriptorType::STORAGE_BUFFER];
            let bindings = [binding(0, kinds[0]), binding(1, kinds[1]), binding(2, kinds[2])];
            self.set_layout = d.create_descriptor_set_layout(&vk::DescriptorSetLayoutCreateInfo::default().bindings(&bindings), None).map_err(failed("shader's inputs"))?;
            let params = [vk::PushConstantRange { stage_flags: vk::ShaderStageFlags::COMPUTE, offset: 0, size: PARAMS }];
            let layouts = [self.set_layout];
            self.layout = d.create_pipeline_layout(&vk::PipelineLayoutCreateInfo::default().set_layouts(&layouts).push_constant_ranges(&params), None).map_err(failed("shader's inputs"))?;

            let code: Vec<u32> = include_bytes!(concat!(env!("OUT_DIR"), "/nv12.spv")).as_chunks::<4>().0.iter().map(|b| u32::from_ne_bytes(*b)).collect();
            self.shader = d.create_shader_module(&vk::ShaderModuleCreateInfo::default().code(&code), None).map_err(failed("shader"))?;
            let stage = vk::PipelineShaderStageCreateInfo::default().stage(vk::ShaderStageFlags::COMPUTE).module(self.shader).name(c"main");
            let info = [vk::ComputePipelineCreateInfo::default().stage(stage).layout(self.layout)];
            self.pipeline = d.create_compute_pipelines(vk::PipelineCache::null(), &info, None).map_err(|(_, e)| failed("shader")(e))?[0];

            let sizes = kinds.map(|ty| vk::DescriptorPoolSize { ty, descriptor_count: 1 });
            self.descriptors = d.create_descriptor_pool(&vk::DescriptorPoolCreateInfo::default().max_sets(1).pool_sizes(&sizes), None).map_err(failed("shader's inputs"))?;
            self.set = d.allocate_descriptor_sets(&vk::DescriptorSetAllocateInfo::default().descriptor_pool(self.descriptors).set_layouts(&layouts)).map_err(failed("shader's inputs"))?[0];

            let again = vk::CommandPoolCreateFlags::RESET_COMMAND_BUFFER;
            self.commands = d.create_command_pool(&vk::CommandPoolCreateInfo::default().queue_family_index(self.family).flags(again), None).map_err(failed("commands"))?;
            self.command = d.allocate_command_buffers(&vk::CommandBufferAllocateInfo::default().command_pool(self.commands).command_buffer_count(1)).map_err(failed("commands"))?[0];
            self.fence = d.create_fence(&vk::FenceCreateInfo::default(), None).map_err(failed("fence"))?;

            let bytes = self.stride as u64 * self.size.1 as u64 * 3 / 2;
            let usage = vk::BufferUsageFlags::STORAGE_BUFFER | vk::BufferUsageFlags::TRANSFER_SRC;
            self.nv12 = d.create_buffer(&vk::BufferCreateInfo::default().size(bytes).usage(usage), None).map_err(failed("buffer"))?;
            let needs = d.get_buffer_memory_requirements(self.nv12);
            let kind = self.memory_type(needs.memory_type_bits, vk::MemoryPropertyFlags::DEVICE_LOCAL).ok_or("no memory for the buffer")?;
            self.nv12_memory = d.allocate_memory(&vk::MemoryAllocateInfo::default().allocation_size(needs.size).memory_type_index(kind), None).map_err(failed("buffer"))?;
            d.bind_buffer_memory(self.nv12, self.nv12_memory, 0).map_err(failed("buffer"))?;

            let sampler = [vk::DescriptorImageInfo::default().sampler(self.sampler)];
            let buffer = [vk::DescriptorBufferInfo { buffer: self.nv12, offset: 0, range: vk::WHOLE_SIZE }];
            let write = |n: usize| vk::WriteDescriptorSet::default().dst_set(self.set).dst_binding(n as u32).descriptor_type(kinds[n]);
            d.update_descriptor_sets(&[write(1).image_info(&sampler), write(2).buffer_info(&buffer)], &[]);
            Ok(())
        }
    }

    /// One of the kinds of memory in `allowed`, of these properties if there is.
    fn memory_type(&self, allowed: u32, wanted: vk::MemoryPropertyFlags) -> Option<u32> {
        let kinds = &self.memory.memory_types[..self.memory.memory_type_count as usize];
        let find = |wanted| kinds.iter().enumerate().position(|(n, k)| allowed & (1 << n) != 0 && k.property_flags.contains(wanted));
        find(wanted).or_else(|| find(Default::default())).map(|n| n as u32)
    }

    /// The window in `buf` into the encoder's `frame`, from its pool. It has
    /// been drawn, and can be drawn into again once this returns.
    ///
    /// # Safety
    /// `frame` is a valid Vulkan frame of this device, NV12 and of the video's
    /// size.
    pub unsafe fn convert(&self, buf: &Dmabuf, frame: *mut ff::AVFrame) -> Result<(), String> {
        let mut taken = Taken::default();
        // SAFETY: as in `new`. Once `run` returns, the GPU is done with it all,
        // or hangs: then what it may still use is left alone.
        unsafe {
            let done = self.take(buf, &mut taken).and_then(|()| self.run(&taken, buf, &mut *((*frame).data[0] as *mut ff::AVVkFrame)));
            if done.as_ref().is_ok_and(|done| !done) {
                return Err("the GPU didn't finish converting".into());
            }
            self.device.destroy_image_view(taken.view, None);
            self.device.destroy_image(taken.image, None);
            self.device.free_memory(taken.memory, None);
            done.map(|_| ())
        }
    }

    unsafe fn take(&self, buf: &Dmabuf, taken: &mut Taken) -> Result<(), String> {
        // Argb8888 is B, G, R, A in memory.
        let format = match buf.format().code {
            Fourcc::Argb8888 | Fourcc::Xrgb8888 => vk::Format::B8G8R8A8_UNORM,
            other => return Err(format!("no format for {other:?}")),
        };
        let fds: Vec<_> = buf.handles().collect();
        if fds.iter().any(|fd| inode(fd.as_raw_fd()) != inode(fds[0].as_raw_fd())) {
            return Err("its planes are apart".into());
        }
        let modifier = u64::from(buf.format().modifier);
        let handle = vk::ExternalMemoryHandleTypeFlags::DMA_BUF_EXT;
        let (tiling, usage) = (vk::ImageTiling::DRM_FORMAT_MODIFIER_EXT, vk::ImageUsageFlags::SAMPLED);
        // SAFETY: valid handles and complete descriptions; `taken` is freed by
        // the caller, also on errors.
        unsafe {
            let mut layout = vk::PhysicalDeviceImageDrmFormatModifierInfoEXT::default().drm_format_modifier(modifier);
            let mut external = vk::PhysicalDeviceExternalImageFormatInfo::default().handle_type(handle);
            let asked = vk::PhysicalDeviceImageFormatInfo2::default().format(format).ty(vk::ImageType::TYPE_2D).tiling(tiling).usage(usage).push_next(&mut external).push_next(&mut layout);
            let mut can = vk::ExternalImageFormatProperties::default();
            let mut limits = vk::ImageFormatProperties2::default().push_next(&mut can);
            self.instance.get_physical_device_image_format_properties2(self.gpu, &asked, &mut limits).map_err(failed("Vulkan doesn't take windows in this layout"))?;
            let most = limits.image_format_properties.max_extent;
            if buf.width() > most.width || buf.height() > most.height || !can.external_memory_properties.external_memory_features.contains(vk::ExternalMemoryFeatureFlags::IMPORTABLE) {
                return Err("Vulkan doesn't take windows in this layout".into());
            }

            let planes: Vec<_> = buf.offsets().zip(buf.strides()).map(|(offset, stride)| vk::SubresourceLayout { offset: offset as u64, row_pitch: stride as u64, ..Default::default() }).collect();
            let mut layout = vk::ImageDrmFormatModifierExplicitCreateInfoEXT::default().drm_format_modifier(modifier).plane_layouts(&planes);
            let mut external = vk::ExternalMemoryImageCreateInfo::default().handle_types(handle);
            let info = vk::ImageCreateInfo::default()
                .image_type(vk::ImageType::TYPE_2D)
                .format(format)
                .extent(vk::Extent3D { width: buf.width(), height: buf.height(), depth: 1 })
                .mip_levels(1)
                .array_layers(1)
                .samples(vk::SampleCountFlags::TYPE_1)
                .tiling(tiling)
                .usage(usage)
                .push_next(&mut external)
                .push_next(&mut layout);
            taken.image = self.device.create_image(&info, None).map_err(failed("window's image"))?;

            let fd = fds[0].try_clone_to_owned().map_err(|e| e.to_string())?;
            let mut from = vk::MemoryFdPropertiesKHR::default();
            self.memory_fd.get_memory_fd_properties(handle, fd.as_raw_fd(), &mut from).map_err(failed("window's memory"))?;
            let needs = self.device.get_image_memory_requirements(taken.image);
            let kind = self.memory_type(needs.memory_type_bits & from.memory_type_bits, Default::default()).ok_or("no kind of memory for the window")?;
            let mut alone = vk::MemoryDedicatedAllocateInfo::default().image(taken.image);
            let mut import = vk::ImportMemoryFdInfoKHR::default().handle_type(handle).fd(fd.as_raw_fd());
            let info = vk::MemoryAllocateInfo::default().allocation_size(needs.size).memory_type_index(kind).push_next(&mut import).push_next(&mut alone);
            taken.memory = self.device.allocate_memory(&info, None).map_err(failed("window's memory"))?;
            let _ = fd.into_raw_fd(); // it's Vulkan's now
            self.device.bind_image_memory(taken.image, taken.memory, 0).map_err(failed("window's memory"))?;
            let info = vk::ImageViewCreateInfo::default().image(taken.image).view_type(vk::ImageViewType::TYPE_2D).format(format).subresource_range(COLOUR);
            taken.view = self.device.create_image_view(&info, None).map_err(failed("window's image"))?;
        }
        Ok(())
    }

    /// False: the GPU didn't finish in time.
    unsafe fn run(&self, taken: &Taken, buf: &Dmabuf, frame: &mut ff::AVVkFrame) -> Result<bool, String> {
        let (d, cmd) = (&self.device, self.command);
        let (w, h) = self.size;
        let colour = self.stride * h;
        // Either one image with both planes, or one image for each.
        let apart = frame.img[1] != 0;
        let images: Vec<vk::Image> = frame.img[..if apart { 2 } else { 1 }].iter().map(|i| vk::Handle::from_raw(*i)).collect();
        // SAFETY: valid handles, `frame`'s as FFmpeg documents them: waited for
        // at `sem_value`, and signalled at the next.
        unsafe {
            let image = [vk::DescriptorImageInfo::default().image_view(taken.view).image_layout(vk::ImageLayout::GENERAL)];
            d.update_descriptor_sets(&[vk::WriteDescriptorSet::default().dst_set(self.set).dst_binding(0).descriptor_type(vk::DescriptorType::SAMPLED_IMAGE).image_info(&image)], &[]);
            d.begin_command_buffer(cmd, &vk::CommandBufferBeginInfo::default().flags(vk::CommandBufferUsageFlags::ONE_TIME_SUBMIT)).map_err(failed("commands"))?;

            let (compute, transfer) = (vk::PipelineStageFlags::COMPUTE_SHADER, vk::PipelineStageFlags::TRANSFER);
            let window = |from, to| vk::ImageMemoryBarrier::default().image(taken.image).subresource_range(COLOUR).old_layout(vk::ImageLayout::GENERAL).new_layout(vk::ImageLayout::GENERAL).src_queue_family_index(from).dst_queue_family_index(to);
            let acquire = [window(self.outside, self.family).dst_access_mask(vk::AccessFlags::SHADER_READ)];
            d.cmd_pipeline_barrier(cmd, vk::PipelineStageFlags::TOP_OF_PIPE, compute, Default::default(), &[], &[], &acquire);

            d.cmd_bind_pipeline(cmd, vk::PipelineBindPoint::COMPUTE, self.pipeline);
            d.cmd_bind_descriptor_sets(cmd, vk::PipelineBindPoint::COMPUTE, self.layout, 0, &[self.set], &[]);
            let params: Vec<u8> = [w, h, self.stride, colour].iter().flat_map(|v| v.to_ne_bytes()).collect();
            d.cmd_push_constants(cmd, self.layout, vk::ShaderStageFlags::COMPUTE, 0, &params);
            d.cmd_dispatch(cmd, w.div_ceil(GROUP.0), h.div_ceil(GROUP.1), 1);

            let written = [vk::BufferMemoryBarrier::default()
                .buffer(self.nv12)
                .size(vk::WHOLE_SIZE)
                .src_access_mask(vk::AccessFlags::SHADER_WRITE)
                .dst_access_mask(vk::AccessFlags::TRANSFER_READ)
                .src_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
                .dst_queue_family_index(vk::QUEUE_FAMILY_IGNORED)];
            // (What was in the encoder's image goes: no need to ask its last
            // queue for it.)
            let empty = |image: &vk::Image| {
                vk::ImageMemoryBarrier::default()
                    .image(*image)
                    .subresource_range(COLOUR)
                    .old_layout(vk::ImageLayout::UNDEFINED)
                    .new_layout(vk::ImageLayout::TRANSFER_DST_OPTIMAL)
                    .dst_access_mask(vk::AccessFlags::TRANSFER_WRITE)
                    .src_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
                    .dst_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
            };
            let empty: Vec<_> = images.iter().map(empty).collect();
            d.cmd_pipeline_barrier(cmd, compute, transfer, Default::default(), &[], &written, &[]);
            d.cmd_pipeline_barrier(cmd, transfer, transfer, Default::default(), &[], &[], &empty);
            let release = [window(self.family, self.outside)];
            d.cmd_pipeline_barrier(cmd, compute, vk::PipelineStageFlags::BOTTOM_OF_PIPE, Default::default(), &[], &[], &release);

            let aspects = if apart { [vk::ImageAspectFlags::COLOR; 2] } else { [vk::ImageAspectFlags::PLANE_0, vk::ImageAspectFlags::PLANE_1] };
            for (n, aspect) in aspects.into_iter().enumerate() {
                let less = n as u32 + 1; // (colour: two bytes for every two pixels, at half the size)
                let copy = [vk::BufferImageCopy {
                    buffer_offset: n as u64 * colour as u64,
                    buffer_row_length: self.stride / less,
                    buffer_image_height: 0,
                    image_subresource: vk::ImageSubresourceLayers { aspect_mask: aspect, mip_level: 0, base_array_layer: 0, layer_count: 1 },
                    image_offset: Default::default(),
                    image_extent: vk::Extent3D { width: w / less, height: h / less, depth: 1 },
                }];
                d.cmd_copy_buffer_to_image(cmd, self.nv12, images[if apart { n } else { 0 }], vk::ImageLayout::TRANSFER_DST_OPTIMAL, &copy);
            }
            d.end_command_buffer(cmd).map_err(failed("commands"))?;

            let sems: Vec<vk::Semaphore> = frame.sem[..images.len()].iter().map(|s| vk::Handle::from_raw(*s)).collect();
            let before = &frame.sem_value[..images.len()];
            let after: Vec<u64> = before.iter().map(|v| v + 1).collect();
            let stages = vec![transfer; sems.len()];
            let mut values = vk::TimelineSemaphoreSubmitInfo::default().wait_semaphore_values(before).signal_semaphore_values(&after);
            let commands = [cmd];
            let submit = vk::SubmitInfo::default().command_buffers(&commands).wait_semaphores(&sems).wait_dst_stage_mask(&stages).signal_semaphores(&sems).push_next(&mut values);
            d.reset_fences(&[self.fence]).map_err(failed("fence"))?;
            d.queue_submit(self.queue, &[submit], self.fence).map_err(failed("converting"))?;
            for (n, value) in after.iter().enumerate() {
                frame.sem_value[n] = *value;
                frame.layout[n] = vk::ImageLayout::TRANSFER_DST_OPTIMAL.as_raw() as _;
                // (The semaphore covers the copy, which the encoder's queue has
                // no name for.)
                frame.access[n] = vk::AccessFlags::empty().as_raw() as _;
            }
            match d.wait_for_fences(&[self.fence], true, TIMEOUT_NS) {
                Ok(()) => Ok(true),
                Err(e) => {
                    tracing::warn!("converting a {}x{} window: {e}", buf.width(), buf.height());
                    Ok(false)
                }
            }
        }
    }
}

impl Drop for Converter {
    fn drop(&mut self) {
        // SAFETY: each is null or ours, and idle.
        unsafe {
            let d = &self.device;
            let _ = d.device_wait_idle();
            d.destroy_buffer(self.nv12, None);
            d.free_memory(self.nv12_memory, None);
            d.destroy_fence(self.fence, None);
            d.destroy_command_pool(self.commands, None);
            d.destroy_descriptor_pool(self.descriptors, None);
            d.destroy_pipeline(self.pipeline, None);
            d.destroy_shader_module(self.shader, None);
            d.destroy_pipeline_layout(self.layout, None);
            d.destroy_descriptor_set_layout(self.set_layout, None);
            d.destroy_sampler(self.sampler, None);
        }
    }
}
