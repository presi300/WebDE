// A window's colours for the video encoder, on the GPU (vulkan_frames.rs): RGB
// to NV12, BT.601 in limited range as in video.rs, scaled to the video's size.
// A plane of brightness, then one of colour at half the size, in a buffer.

struct Params {
    // The video's.
    size: vec2<u32>,
    // Bytes from one row to the next, a multiple of 4.
    stride: u32,
    // Where the plane of colour starts, in bytes.
    colour: u32,
}

var<immediate> p: Params;
@group(0) @binding(0) var window: texture_2d<f32>;
@group(0) @binding(1) var between: sampler;
@group(0) @binding(2) var<storage, read_write> nv12: array<u32>;

fn at(x: u32, y: u32, off: f32) -> vec3<f32> {
    let spot = (vec2<f32>(f32(x), f32(y)) + off) / vec2<f32>(p.size);
    return textureSampleLevel(window, between, spot, 0.0).rgb;
}

fn brightness(c: vec3<f32>) -> f32 {
    return dot(c, vec3<f32>(0.299, 0.587, 0.114));
}

fn byte(v: f32) -> u32 {
    return u32(clamp(round(v), 0.0, 255.0));
}

// Each does 4 pixels of 2 rows: whole words, so no two write the same one.
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
    let x = id.x * 4u;
    let y = id.y * 2u;
    if x >= p.size.x || y >= p.size.y {
        return;
    }
    for (var row = 0u; row < 2u; row++) {
        var word = 0u;
        for (var i = 0u; i < 4u; i++) {
            word |= byte(16.0 + 219.0 * brightness(at(x + i, y + row, 0.5))) << (8u * i);
        }
        nv12[(y + row) * p.stride / 4u + id.x] = word;
    }
    var word = 0u;
    for (var i = 0u; i < 2u; i++) {
        // Between four pixels: their average.
        let c = at(x + 2u * i, y, 1.0);
        let l = brightness(c);
        let u = byte(128.0 + 224.0 * (c.b - l) / 1.772);
        let v = byte(128.0 + 224.0 * (c.r - l) / 1.402);
        word |= (u | (v << 8u)) << (16u * i);
    }
    nv12[p.colour / 4u + id.y * p.stride / 4u + id.x] = word;
}
