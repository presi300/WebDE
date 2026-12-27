// The site's first lines. The stand-in for the server has to be there before the shell's own.
import './server';
import '@webde/shell/src/main.tsx';
import './plain.css';
import { openSite } from './open';

openSite();

// Should the shell ever fail to draw, there's still the plain version.
addEventListener('error', () => setTimeout(() => {
  if (!document.getElementById('root')!.childElementCount) delete document.documentElement.dataset.desktop;
}));
