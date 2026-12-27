// The site as one page to read: for search engines, and browsers without JavaScript. Drawn as the
// site is built (vite.config.ts), from the same pages as the windows. Not part of the script.
import { renderToStaticMarkup } from 'react-dom/server';
import { Devices, Games, Guide, NEEDS, Phone, Rough, WAYS } from './pages';
import { DOCS, REPO } from './site';

const drawn = () => renderToStaticMarkup(
  <>
    <header className="site">
      <h1>Leave it here. Find it there.</h1>
      <p>WebDE runs your Linux apps on your own machine and shows them as a full desktop in any browser. Close the tab, and open it on another device: everything is where you left it.</p>
      <nav aria-label="WebDE"><a href="#install">Install</a><a href={DOCS}>Documentation</a><a href={REPO}>Source code on GitHub</a></nav>
    </header>
    <Devices />
    <Games />
    <Phone />
    <section className="site install text" id="install">
      <h2>Install WebDE</h2>
      <p>{NEEDS}</p>
      {Object.values(WAYS).map((w) => (
        <div key={w.label}>
          <h3>{w.label}</h3>
          <p>{w.before}</p>
          <Guide guide={w.guide} />
          {w.blocks.map((b) => <div className="code" key={b.name}><div className="name">{b.name}</div><pre><code>{b.code}</code></pre></div>)}
          {w.after}
        </div>
      ))}
      <Rough />
    </section>
  </>,
);

/** (Out of sight, its pictures aren't fetched: React would ask for them at once.) */
export const plain = () => drawn().replace(/<link rel="preload"[^>]*>/g, '').replaceAll('<img ', '<img loading="lazy" ');
