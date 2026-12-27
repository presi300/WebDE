// What vite.config.ts puts in: the icons as SVG, and WebDE's version.
declare module 'virtual:icons' { const icons: Record<'house' | 'tablet' | 'gamepad' | 'phone' | 'download' | 'book' | 'git' | 'settings', string>; export default icons; }
declare const WEBDE_VERSION: string;
