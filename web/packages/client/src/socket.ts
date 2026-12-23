// A WebSocket to WebDE's server.

export const socket = (path: string) => new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${path}`);
