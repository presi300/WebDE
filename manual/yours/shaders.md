<!-- covers: docs/guide/desktop.md -->

# Make an animated wallpaper

Animated wallpapers are **shaders**: small programs that draw a picture on your graphics card. You can write one, or use one
that others have shared, for example on [shadertoy.com](https://www.shadertoy.com).

## Add one

1. Go to **Settings → Appearance → Wallpaper**, and click **Add a shader…**.
2. Paste its code.
3. You see it move. If there's a mistake, the line is marked.
4. Save it. It's now among your wallpapers.

To change it later, click the pencil on it.

> [!TIP]
> New to this? [The Book of Shaders](https://thebookofshaders.com) teaches it from the first line, and its examples work
> here.

While you work, the wallpaper stands still. You can choose the moment at which it stops.

<details>
<summary>Use a shader from shadertoy.com that has several tabs</summary>

1. Save each tab as a file, with its name: `Image.glsl`, `Buffer A.glsl`, `Common.glsl` and so on. Save the pictures it uses
   too, because WebDE doesn't load any from other websites.
2. In WebDE, click **Open files…**, and choose them all together.
3. Under **Inputs**, choose the same ones for each file as on the website.

Such code stays under its author's licence. Without another one, that's the website's, which doesn't allow commercial use.

</details>

<details>
<summary>What doesn't work</summary>

Shaders can't make sound, or use sound, videos, the camera or the keyboard. The mouse is always at 0. Your browser needs
WebGL 2.

</details>

<details>
<summary>Too slow?</summary>

Each browser tests a shader first. It draws slow ones with fewer pixels, and doesn't move those that are far too slow. If a
shader crashes the graphics, you get a plain picture. **Test again** under **Performance on this device** gives it another
chance.

</details>

<details>
<summary>For those who write shaders</summary>

- **Two styles work:** `mainImage` with `iTime`, `iResolution`, `iTimeDelta`, `iFrameRate`, `iFrame` and `iDate`, as on
  shadertoy.com. Or `main` with `u_time` and `u_resolution`, or `time` and `resolution`.
- **Files:** they're in `~/.local/share/webde/shaders/` on the server. Change them there with your own editor, and reload the
  page. Files that you copy there can be added with **Add from the server…**.
- **Including other files:** `#include "noise.glsl"` looks next to the shader, and in that folder. A library such as
  [LYGIA](https://lygia.xyz) only has to be there once.
- **Inputs** can be a picture, another shader or the shader's own last frame. They're saved in the code:

  ```glsl
  #iChannel0 "noise.png"
  #iChannel0::WrapMode "Clamp"     // or Repeat, Mirror
  #iChannel0::MagFilter "Nearest"  // or Linear
  #iChannel1 "bufferA.glsl"
  #iChannel2 "self"
  ```

- **Limits:** passes have slightly more than 1080p at most. A shader that reads its own last frame has to run from its
  beginning to reach a moment, for up to 15 seconds. Unless you choose another one, it stops at its 24th second.

</details>
