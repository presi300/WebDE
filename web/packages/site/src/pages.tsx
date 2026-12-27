// The site's pages, each drawn in a window by the shell, and most of them in the plain version too
// (plain.tsx). They're made of the shell's own components and tokens, so Settings changes them.
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { toasts, type Session, type Win } from '@webde/client';
import { Button, Tabs } from '@webde/kit';
import { REPO } from './site';
import './pages.css';

const go = (id: string) => dispatchEvent(new CustomEvent('site-open', { detail: `site-${id}` }));
export const onlyInWebDE = (what: string) => toasts.show(`${what} in WebDE itself, once it’s installed.`, 5000);

function Welcome({ s }: { s: Session }) {
  return (
    <div className="site welcome">
      <h1>
        <span className="here">Leave it here.</span>
        <span className="there">Find it there.</span>
      </h1>
      <p className="here">Your Linux apps run on your own machine, and keep running.</p>
      <p className="there">Any browser opens the desktop they’re on, just as you left it.</p>
      <footer>
        <p>This website is WebDE’s own desktop. {s.mobile ? 'Go home for more apps.' : 'Move the windows, open the apps, or change how it all looks.'}</p>
        <Button onClick={() => go('settings')}>Change the look</Button>
        <Button variant="primary" onClick={() => go('install')}>Install WebDE</Button>
      </footer>
    </div>
  );
}

export const Games = () => (
  <div className="site games">
    <img src="./img/game.webp" alt="A race in SuperTuxKart, in a WebDE window." />
    <div className="text">
      <h2>Big games, small laptop.</h2>
      <p>The game runs on your machine’s GPU and reaches you as hardware-encoded video. Controllers, rumble and mouse capture work too.</p>
    </div>
  </div>
);

/** `mobile`: whether the site is in that mode now (not said in the plain version). */
export const Phone = ({ mobile }: { mobile?: boolean }) => (
  <div className="site phone text">
    <img className="upright" src="./img/phone-calc.webp" alt="A calculator app filling a phone’s screen, with back, home and app buttons under it." />
    <div>
      <h2>On a phone, it acts like one.</h2>
      <p>Apps fill the screen. There’s a home screen, an app switcher and an on&#8209;screen keyboard. For a game, turn it sideways.</p>
      <img src="./img/phone-game.webp" alt="SuperTuxKart on a phone held sideways." />
      {mobile !== undefined && <p className="k-weak">{mobile ? 'This website is running in that mode now.' : 'Open this website on a phone to try it.'}</p>}
    </div>
  </div>
);

export const Devices = () => (
  <div className="site devices text">
    <h2>Close the tab. Nothing closes.</h2>
    <p>Open WebDE on another device and the same windows are waiting.</p>
    <img src="./img/tablet.webp" alt="A drawing in Krita, in WebDE at the size of a tablet." />
    <div className="lists">
      <section>
        <h3>On your machine</h3>
        <ul><li>GTK, Qt, Electron and X11 apps</li><li>Flatpaks and games</li><li>Your files, and your GPU</li><li>Several sessions, running while you’re away</li></ul>
      </section>
      <section>
        <h3>On any device</h3>
        <ul><li>A browser, and nothing to install</li><li>Mouse, keyboard, touch or a controller</li><li>Sound, microphone and camera</li><li>Copy, paste, and files you drag in</li></ul>
      </section>
    </div>
  </div>
);

export const NEEDS = 'You need a Linux machine, best with an AMD or Intel GPU. Every other device only needs a browser.';
export const Rough = () => <p className="k-weak">WebDE is a working proof of concept, so expect rough edges. Read <a href={`${REPO}#security`} target="_blank" rel="noopener">Security</a> before you open it to other devices.</p>;

/** The ways to install WebDE. */
export const WAYS: Record<'nixos' | 'debian' | 'docker' | 'nix', { label: string; before: ReactNode; code: string; after: string }> = {
  nixos: { label: 'NixOS', before: 'Add WebDE to your flake, enable it and rebuild.', after: 'WebDE then appears on your login screen.',
    code: 'inputs.webde.url = "github:presi300/WebDE";\n\n# in your system\'s modules\nwebde.nixosModules.default\n{ services.webde.enable = true; }' },
  debian: { label: 'Debian, Ubuntu', before: <>For Debian 13 and Ubuntu 26.04. Download the <a href={`${REPO}/releases`} target="_blank" rel="noopener">package for your system</a> first.</>, after: 'Open the login link it prints.',
    code: 'sudo apt install ./webde-*.deb\nwebde' },
  docker: { label: 'Docker', before: 'Apps run inside the container. Choose a password of at least 8 characters.', after: 'Open http://localhost:8080 and log in.',
    code: 'docker run -d --name webde -p 127.0.0.1:8080:8080 \\\n  --device /dev/dri \\\n  --group-add "$(stat -c %g /dev/dri/renderD128)" \\\n  --shm-size 1g -v webde-home:/home/webde \\\n  -e WEBDE_PASSWORD=\'a password of your own\' \\\n  ghcr.io/presi300/webde:' + WEBDE_VERSION },
  nix: { label: 'Try with Nix', before: 'On any Linux with Nix and flakes, without installing anything.', after: 'Open the login link it prints.',
    code: 'nix run github:presi300/WebDE' },
};

function Install() {
  const [way, setWay] = useState<keyof typeof WAYS>('nixos');
  const [copied, setCopied] = useState(false);
  const code = useRef<HTMLElement>(null);
  useEffect(() => setCopied(false), [way]);
  const w = WAYS[way];
  const copy = async () => {
    try { await navigator.clipboard.writeText(w.code); setCopied(true); setTimeout(() => setCopied(false), 1800); }
    catch { getSelection()?.selectAllChildren(code.current!); toasts.show('The browser didn’t allow copying. The commands are selected instead.'); }
  };
  return (
    <div className="site install text">
      <h2>Install WebDE</h2>
      <p>{NEEDS}</p>
      <Tabs value={way} label="Your system" options={Object.entries(WAYS).map(([value, x]) => ({ value: value as keyof typeof WAYS, label: x.label }))} onChange={setWay} />
      <p>{w.before}</p>
      <div className="code"><pre tabIndex={0}><code ref={code}>{w.code}</code></pre><Button size="sm" icon={copied ? Check : Copy} onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button></div>
      <p>{w.after}</p>
      <Rough />
    </div>
  );
}

/** The windows' contents, by app (the shell's `moreWebApps`). */
export const PAGES: Record<string, ComponentType<{ s: Session; w: Win }>> = {
  'site-welcome': Welcome,
  'site-games': Games,
  'site-phone': ({ s }) => <Phone mobile={!!s.mobile} />,
  'site-devices': Devices,
  'site-install': Install,
};
