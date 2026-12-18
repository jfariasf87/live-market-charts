// The live socket of a signed-in tab, for every feature inside the frame: made and connected when
// the frame opens, closed when it goes (signing out). It tries again at once when the network
// comes back or the tab is looked at again, rather than waiting out its delay.
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react';
import { LiveSocket, type SocketOptions, type SocketState } from './socket.ts';

const SocketContext = createContext<LiveSocket | null>(null);

export interface LiveSocketProviderProps {
  readonly options?: SocketOptions;
  readonly children: ReactNode;
}

/** Makes the tab's live socket for what is inside. */
export function LiveSocketProvider({ options, children }: LiveSocketProviderProps) {
  const [socket] = useState(() => new LiveSocket(options));
  useEffect(() => {
    socket.connect();
    const retry = () => socket.retryNow();
    const seen = () => {
      if (document.visibilityState === 'visible') socket.retryNow();
    };
    globalThis.addEventListener('online', retry);
    document.addEventListener('visibilitychange', seen);
    return () => {
      globalThis.removeEventListener('online', retry);
      document.removeEventListener('visibilitychange', seen);
      socket.close();
    };
  }, [socket]);
  return <SocketContext.Provider value={socket}>{children}</SocketContext.Provider>;
}

/** The tab's live socket; only inside the signed-in frame. */
export function useLiveSocket(): LiveSocket {
  const socket = useContext(SocketContext);
  if (socket === null) throw new Error('useLiveSocket needs the signed-in frame around it.');
  return socket;
}

/**
 * The tab's live socket, or `null` outside the frame: for a part that can also draw from a source
 * of its own (a chart following a room).
 */
export function useOptionalLiveSocket(): LiveSocket | null {
  return useContext(SocketContext);
}

/** Where the live socket is, following it. */
export function useSocketState(): SocketState {
  const socket = useLiveSocket();
  return useSyncExternalStore(
    (changed) => socket.onState(changed),
    () => socket.state,
    () => socket.state,
  );
}
