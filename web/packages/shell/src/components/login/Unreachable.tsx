// The page opened, from the files kept in the browser, but the server
// doesn't answer: says so, and goes on by itself once it does.

import { useEffect } from 'react';
import { RotateCw, Unplug } from 'lucide-react';
import { api, LoginNeeded } from '@webde/client';
import { Button, MessageCard } from '@webde/kit';

/** How often it asks again: soon enough not to wait for, and no load. */
const RETRY_MS = 3000;

export function Unreachable() {
  useEffect(() => {
    const t = setInterval(() => {
      api.me().then(() => location.reload(), (e) => { if (e instanceof LoginNeeded) location.reload(); });
    }, RETRY_MS);
    return () => clearInterval(t);
  }, []);
  return (
    <MessageCard icon={Unplug} title="Can’t reach WebDE" className="login-card"
      actions={<Button icon={RotateCw} onClick={() => location.reload()}>Try again</Button>}>
      <p><b>{location.host}</b> isn’t responding. The server may be turned off or asleep, or this device may not be connected to its network or VPN.</p>
      <p>WebDE opens automatically when the server responds. Your sessions keep running as long as the server does.</p>
    </MessageCard>
  );
}
