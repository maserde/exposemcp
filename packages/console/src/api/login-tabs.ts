const CHANNEL = 'exposemcp-login';

export interface TabLogin {
  userId: string;
  /** When the person authenticated. */
  authenticatedAt: string;
}
type Message = ({ type: 'login'; tab: string } & TabLogin) | { type: 'used'; tab: string };

export interface LoginTabs {
  /** Tells the other tabs who is signed in here now. */
  announce: (login: TabLogin) => void;
  close: () => void;
}

/**
 * Connects the tabs of one Hub, which share one session. So a tab can wait for a login that happens in another tab.
 * `onLogin` returns true when this tab waited for the login, and `onUsed` tells the tab of the login about that.
 */
export function connectLoginTabs(onLogin: (login: TabLogin) => boolean, onUsed: () => void): LoginTabs {
  const own = crypto.randomUUID();
  const channel = new BroadcastChannel(CHANNEL);
  /** Sends a message to the other tabs. */
  const send = (message: Message): void => channel.postMessage(message);
  channel.onmessage = ({ data }: MessageEvent<Message>): void => {
    if (data.type === 'used') {
      if (data.tab === own) {
        onUsed();
      }
    } else if (onLogin(data)) {
      send({ type: 'used', tab: data.tab });
    }
  };

  return {
    // Only these two fields: a complete session of the page cannot be sent, and the other tabs do not need it.
    announce: ({ userId, authenticatedAt }) => send({ type: 'login', tab: own, userId, authenticatedAt }),
    close: () => channel.close(),
  };
}
