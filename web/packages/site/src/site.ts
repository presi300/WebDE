// What's on the website: its apps, each a page in a window or a link.
import icons from 'virtual:icons';

export interface SiteApp { id: string; name: string; about: string; icon: keyof typeof icons; colour: string; size: { w: number; h: number }; link?: string; category: string }

export const REPO = 'https://github.com/presi300/WebDE', DOCS = 'https://presi300.github.io/WebDE/docs/';
export const APPS: SiteApp[] = [
  { id: 'welcome', name: 'Welcome', about: 'What WebDE is', icon: 'house', colour: '#8ca0ff', size: { w: 820, h: 440 }, category: 'Utility' },
  { id: 'install', name: 'Install', about: 'NixOS, Debian, Ubuntu, Docker or Nix', icon: 'download', colour: '#4fd1a5', size: { w: 720, h: 630 }, category: 'System' },
  { id: 'devices', name: 'Any device', about: 'What runs where', icon: 'tablet', colour: '#5ec4ff', size: { w: 820, h: 600 }, category: 'Utility' },
  { id: 'games', name: 'Games', about: 'Play from another device', icon: 'gamepad', colour: '#ff8a65', size: { w: 640, h: 540 }, category: 'Game' },
  { id: 'phone', name: 'Phone', about: 'WebDE on a small screen', icon: 'phone', colour: '#f2c94c', size: { w: 780, h: 580 }, category: 'Utility' },
  { id: 'docs', name: 'Docs', about: 'Opens the documentation', icon: 'book', colour: '#b18cff', size: { w: 0, h: 0 }, link: DOCS, category: 'Network' },
  { id: 'github', name: 'GitHub', about: 'Opens the source code', icon: 'git', colour: '#ececf1', size: { w: 0, h: 0 }, link: REPO, category: 'Network' },
  { id: 'settings', name: 'Settings', about: 'Change how this website looks', icon: 'settings', colour: '#a3a3ab', size: { w: 900, h: 640 }, category: 'System' },
];

/** An app's icon, as a picture's address. */
export const picture = (a: SiteApp) => `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect x="2" y="2" width="44" height="44" rx="11" fill="${a.colour}"/><g transform="translate(11 11) scale(1.0833)" fill="none" stroke="#121218" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${icons[a.icon]}</g></svg>`)}`;
