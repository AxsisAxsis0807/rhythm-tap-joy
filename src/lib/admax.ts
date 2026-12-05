/**
 * The owner-confirmed SP 320×50 inline AdMax banner.
 * The management slot number 1237257 is NOT the tag token.
 */
export const ADMAX_ID = "cb996f4b2cbc2c0b8adc2c12ad721c8f";
export const ADMAX_SDK_URL = "https://adm.shinobi.jp/st/t.js";
export const ADMAX_BANNER_SIZE = { width: 320, height: 50 } as const;

type AdRequest = { admax_id: string; type: "banner" };
type AdQueue = { push: (request: AdRequest) => unknown };

declare global {
  interface Window {
    admaxads?: AdQueue;
  }
}

type SdkState = "idle" | "loading" | "loaded" | "failed";
type Session = {
  node: HTMLDivElement;
  owner: HTMLElement | null;
  state: SdkState;
  requested: boolean;
  pending: AdRequest | null;
};

const sessions = new WeakMap<Document, Session>();

function getSession(doc: Document): Session {
  const cached = sessions.get(doc);
  if (cached) return cached;

  const node = doc.createElement("div");
  node.className = "admax-ads";
  node.setAttribute("data-admax-id", ADMAX_ID);
  node.style.display = "inline-block";
  const session: Session = {
    node,
    owner: null,
    state: "idle",
    requested: false,
    pending: null,
  };
  sessions.set(doc, session);
  return session;
}

/** Remove only our own request while it is still in the public array queue. */
function cancelUnconsumedRequest(doc: Document, session: Session): void {
  const queue = doc.defaultView?.admaxads;
  const request = session.pending;
  if (!request) return;
  session.pending = null;
  if (!Array.isArray(queue)) return;

  const index = queue.indexOf(request);
  if (index < 0) return;
  queue.splice(index, 1);
  session.requested = false;
}

function loadSdk(doc: Document, session: Session): void {
  if (session.state !== "idle") return;
  session.state = "loading";
  const script = doc.createElement("script");
  script.src = ADMAX_SDK_URL;
  script.type = "text/javascript";
  script.charset = "utf-8";
  script.async = true;

  script.addEventListener(
    "load",
    () => {
      session.state = "loaded";
      // A successful script load is not proof that an advertisement was shown.
      session.pending = null;
    },
    { once: true },
  );

  script.addEventListener(
    "error",
    () => {
      session.state = "failed";
      cancelUnconsumedRequest(doc, session);
    },
    { once: true },
  );

  try {
    doc.head.appendChild(script);
  } catch {
    session.state = "failed";
    cancelUnconsumedRequest(doc, session);
  }
}

/**
 * One shared slot per Document. The ad stays on Home / Profile only.
 * Register the owner-issued banner request before loading the async SDK.
 * Re-renders, StrictMode, and screen changes do not inject a second SDK.
 *
 * SPA is officially unsupported by AdMax. Reattaching an SDK-owned iframe and
 * post-load queue pushes (after leaving during SDK download) require real-world
 * verification; neither is asserted as an AdMax guarantee here.
 */
export function attachAdMax(host: HTMLElement): () => void {
  const doc = host.ownerDocument;
  const session = getSession(doc);

  // Never create two simultaneous placements for the same ad ID.
  if (session.owner) return () => {};

  session.owner = host;
  host.appendChild(session.node);
  let active = true;

  // React StrictMode cleans up the first effect before this microtask runs.
  queueMicrotask(() => {
    if (!active || session.owner !== host || !session.node.isConnected) return;
    if (session.state === "failed") return;

    const win = doc.defaultView;
    if (!win) return;

    if (!session.requested) {
      try {
        win.admaxads ||= [] as AdRequest[];
        const request: AdRequest = { admax_id: ADMAX_ID, type: "banner" };
        // The initially empty array is consumed by the SDK on first load.
        // On a later visit, only the public push API is used (no private resets).
        win.admaxads.push(request);
        session.requested = true;
        session.pending = session.state === "loaded" ? null : request;
      } catch {
        // No retry loop, refresh, or dependency on advertising for the game.
        session.requested = true;
        return;
      }
    }

    loadSdk(doc, session);
  });

  return () => {
    active = false;
    if (session.owner !== host) return;
    // If a page transition happened before SDK consumption, the queued entry
    // must not point at a removed slot. If already consumed, never alter it.
    if (session.state === "idle" || session.state === "loading") {
      cancelUnconsumedRequest(doc, session);
    }
    session.node.remove();
    session.owner = null;
  };
}
