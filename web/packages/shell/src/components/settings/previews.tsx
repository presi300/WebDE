// Pictures of choices in Settings, drawn with the real components at a
// small size (Miniature), so they can't drift from what they show.

import { Folder, LayoutGrid } from 'lucide-react';
import { Button, cls, Icon, Miniature, TitleBar, Toggle, type WindowButtons } from '../../kit';
import type { Theme } from '../../shell/config';
import { ShaderPicture } from '../saver/ShaderPicture';
import { shaderOf, wallpaperCss } from '../../shell/wallpapers';

export const buttonsOf = (t: Theme): WindowButtons => ({ style: t.buttonStyle, placement: t.buttons });

/** The desktop in a theme: the wallpaper, a window in front, a bar. */
export function ThemePreview({ mode, theme }: { mode: Theme['mode']; theme: Theme }) {
  const shader = shaderOf(theme.wallpaper);
  return (
    <Miniature width={320} height={150} fit label={`The ${mode} theme`}>
      <div className={cls('set-mini-desk', mode === 'light' ? 'k-light' : 'k-dark')} style={{ background: wallpaperCss(theme.wallpaper, true) }}>
        {shader && <ShaderPicture id={shader} value={theme.wallpaper} className="set-mini-shader" />}
        <div className="set-mini-window">
          <TitleBar title="Files" icon={<Icon icon={Folder} size={14} />} focused buttons={buttonsOf(theme)} />
          <div className="set-mini-body">
            <span className="set-mini-row"><span className="set-mini-text">Show hidden files</span><Toggle value label="Show hidden files" onChange={() => {}} /></span>
            <span className="set-mini-line" />
            <span className="set-mini-line set-mini-short" />
          </div>
        </div>
        <div className="set-mini-bar">
          <Button size="sm" variant="primary" icon={LayoutGrid}>Apps</Button>
        </div>
      </div>
    </Miniature>
  );
}

/** A title bar with the window buttons as `buttons` says. */
export function ButtonsPreview({ buttons, label }: { buttons: WindowButtons; label: string }) {
  return (
    <Miniature width={232} height={32} scale={0.75} label={label} className="set-mini-titlebar">
      <TitleBar title="Files" icon={<Icon icon={Folder} size={14} />} focused buttons={buttons} />
    </Miniature>
  );
}
