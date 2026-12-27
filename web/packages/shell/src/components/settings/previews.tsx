// Pictures of choices in Settings, drawn with the real components at a
// small size (Miniature), so they can't drift from what they show.

import { Folder, LayoutGrid } from 'lucide-react';
import { Button, cls, colorTokens, Icon, Miniature, TitleBar, Toggle, type WindowButtons } from '@webde/kit';
import type { Theme } from '../../shell/config';
import { isDark } from '../../shell/schemes';
import { ShaderPicture } from '../saver/ShaderPicture';
import { shaderOf, wallpaperCss } from '../../shell/wallpapers';

export const buttonsOf = (t: Theme): WindowButtons => ({ style: t.buttonStyle, placement: t.buttons });

/** The desktop in a theme's colours: the wallpaper, a window in front, a bar. */
export function ThemePreview({ name, theme }: { name: string; theme: Theme }) {
  const shader = shaderOf(theme.wallpaper);
  return (
    <Miniature width={320} height={150} fit label={`The desktop in ${name}`}>
      <div className={cls('set-mini-desk', isDark(theme) ? 'k-dark' : 'k-light')} style={{ ...colorTokens(theme), background: wallpaperCss(theme.wallpaper, true) }}>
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
