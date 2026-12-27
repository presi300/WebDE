# WebDE's components

The React components and design tokens that [WebDE](https://github.com/presi300/WebDE)'s desktop is
made of: buttons, fields, tabs, menus, dialogs, tables, title bars, notifications and more. They know
nothing about WebDE, so you can use them in any React 19 project.

They come in dark and light, take any accent colour and any base16 colour scheme, and work from the
keyboard.

## Install

Download `webde-kit-<version>.tgz` from [a release](https://github.com/presi300/WebDE/releases), then:

```sh
npm install ./webde-kit-<version>.tgz react react-dom
```

You need a bundler that handles CSS imports, such as Vite.

## Use

```tsx
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Save } from 'lucide-react';
import { applyTheme, Button, Section, SettingRow, Tabs, Toggle, type KitTheme } from '@webde/kit';
import '@webde/kit/base.css';

const theme: KitTheme = {
  mode: 'dark', scheme: { name: '', colors: [] }, accent: '#8ca0ff',
  blur: true, animations: true, fontFamily: '', fontSize: 14, radius: 8,
};
applyTheme(theme);

function App() {
  const [size, setSize] = useState('m');
  const [sound, setSound] = useState(true);
  return (
    <main style={{ maxWidth: 480, margin: 'var(--space-6) auto', padding: 'var(--space-4)' }}><Section title="Playback">
      <SettingRow label="Sound"><Toggle value={sound} onChange={setSound} label="Sound" /></SettingRow>
      <SettingRow label="Size">
        <Tabs value={size} onChange={setSize} label="Size" options={[{ value: 's', label: 'Small' }, { value: 'm', label: 'Medium' }]} />
      </SettingRow>
      <Button variant="primary" icon={Save}>Save</Button>
    </Section></main>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
```

- **Styles:** importing `@webde/kit` brings the tokens and the components' styles. `base.css` sets up
  the page and its plain elements. The components expect it, so leave it out only if your page has a
  reset of its own that does the same.
- **Theme:** `applyTheme` puts a theme on the page. Call it again to change it. Without it, you get
  WebDE's dark theme. In your own styles, use the tokens: `var(--accent)`, `var(--text)`,
  `var(--space-4)`, `var(--radius)`.
- **State:** values come in as `value` and go out through `onChange`. The components keep none of it.
- **Icons** are [Lucide](https://lucide.dev)'s, passed as components.
- **Menus and dialogs** give the keyboard back to what had it. If that's gone, `onOverlayClosed` says
  what to do instead.

Every component, with its props and rules, is in
[COMPONENTS.md](https://github.com/presi300/WebDE/blob/master/docs/COMPONENTS.md). To see them all in every
state, open `#gallery` on any WebDE page. The names and props can still change between versions.

## Licence

AGPL-3.0-or-later, like the rest of WebDE.
