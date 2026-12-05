import { StrictMode, type ComponentType } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Request = { admax_id: string; type: "banner" };
let Banner: ComponentType<{ enabled?: boolean }>;
let resize: ResizeObserverCallback;
const disconnect = vi.fn();
const adId = "cb996f4b2cbc2c0b8adc2c12ad721c8f";
const sdkUrl = "https://adm.shinobi.jp/st/t.js";
const request: Request = { admax_id: adId, type: "banner" };
const scripts = () => document.querySelectorAll<HTMLScriptElement>(`script[src="${sdkUrl}"]`);
const slot = () => document.querySelector<HTMLDivElement>(".admax-ads");
let postLoadPush: ReturnType<typeof vi.fn>;

function getArrayQueue(): Request[] {
  expect(Array.isArray(window.admaxads)).toBe(true);
  return window.admaxads as unknown as Request[];
}

beforeEach(async () => {
  vi.resetModules();
  ({ AdMaxBanner: Banner } = await import("@/components/app/AdMaxBanner"));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        resize = callback;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  postLoadPush = vi.fn((_request: Request) => {
    const target = slot();
    if (!target) return;
    const frame = document.createElement("iframe");
    frame.dataset.mockAd = "postload";
    target.appendChild(frame);
  });
});

afterEach(() => {
  cleanup();
  scripts().forEach((script) => script.remove());
  delete window.admaxads;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function width(value = 320) {
  await act(async () => {
    resize([{ contentRect: { width: value } } as ResizeObserverEntry], {} as ResizeObserver);
  });
}

/** Synthetic SDK: reads the already queued requests when the script loads. */
async function sdkLoaded() {
  await act(async () => {
    const queued = [...getArrayQueue()];
    for (const queuedRequest of queued) {
      expect(queuedRequest).toEqual(request);
      const node = slot();
      if (node) {
        const frame = document.createElement("iframe");
        frame.dataset.mockAd = "preload";
        node.appendChild(frame);
      }
    }
    window.admaxads = { push: postLoadPush };
    const script = scripts()[0];
    expect(script).toBeDefined();
    script.dispatchEvent(new Event("load"));
  });
}

it("does not render an ad or a SDK script on the server", () => {
  const html = renderToString(<Banner />);
  expect(html).not.toContain("admax-ads");
  expect(scripts()).toHaveLength(0);
});

it("does not load SDK at 319px and loads the exact owner tag at 320px", async () => {
  const view = render(<Banner />);
  await width(319);
  expect(scripts()).toHaveLength(0);
  expect(slot()).toBeNull();
  await width(320);
  expect(slot()?.getAttribute("data-admax-id")).toBe(adId);
  expect(slot()?.style.display).toBe("inline-block");
  expect(getArrayQueue()).toEqual([request]);
  expect(scripts()).toHaveLength(1);
  expect(scripts()[0].getAttribute("charset")).toBe("utf-8");
  expect(scripts()[0].getAttribute("type")).toBe("text/javascript");
  expect(scripts()[0].async).toBe(true);
  expect(view.container.querySelector("[data-admax-host]")?.getAttribute("style")).toContain(
    "width: 320px; height: 50px",
  );
});

it("queues before SDK execution, so an initial-load-only mock SDK can render", async () => {
  render(<Banner />);
  await width();
  expect(getArrayQueue()).toEqual([request]);
  expect(slot()?.querySelector("iframe")).toBeNull();
  await sdkLoaded();
  expect(slot()?.querySelector('iframe[data-mock-ad="preload"]')).toBeTruthy();
  expect(postLoadPush).not.toHaveBeenCalled();
});

it("StrictMode, rerenders and resize do not duplicate scripts or requests", async () => {
  const ui = () => (
    <StrictMode>
      <input aria-label="profile" />
      <Banner />
    </StrictMode>
  );
  const view = render(ui());
  await width(390);
  const first = slot();
  expect(getArrayQueue()).toHaveLength(1);
  await sdkLoaded();
  view.rerender(ui());
  await width(500);
  expect(slot()).toBe(first);
  expect(scripts()).toHaveLength(1);
  expect(postLoadPush).not.toHaveBeenCalled();
});

it("keeps the SDK-owned DOM on Home/Profile revisit but removes it from excluded screens", async () => {
  const view = render(<Banner key="home" />);
  await width();
  await sdkLoaded();
  const firstSlot = slot();
  const firstFrame = firstSlot?.firstChild;
  view.rerender(<button>Select / Play</button>);
  expect(slot()).toBeNull();
  view.rerender(<Banner key="profile" />);
  await width();
  expect(slot()).toBe(firstSlot);
  expect(slot()?.firstChild).toBe(firstFrame);
  expect(scripts()).toHaveLength(1);
  expect(postLoadPush).not.toHaveBeenCalled();
});

it("removes a queued request if the placement unmounts before SDK loading", async () => {
  const view = render(<Banner />);
  await width();
  expect(getArrayQueue()).toHaveLength(1);
  view.rerender(<button>Play</button>);
  expect(slot()).toBeNull();
  expect(getArrayQueue()).toHaveLength(0);
  await sdkLoaded();
  expect(postLoadPush).not.toHaveBeenCalled();
});

it("returns before SDK load with only one current request", async () => {
  const view = render(<Banner key="home" />);
  await width();
  view.rerender(<button>Play</button>);
  expect(getArrayQueue()).toHaveLength(0);
  view.rerender(<Banner key="profile" />);
  await width();
  expect(getArrayQueue()).toEqual([request]);
  expect(scripts()).toHaveLength(1);
  await sdkLoaded();
  expect(slot()?.querySelectorAll("iframe")).toHaveLength(1);
});

it("tries the public post-load queue at most once after a late return; no SDK reinjection", async () => {
  const view = render(<Banner />);
  await width();
  view.rerender(<button>Play</button>);
  await sdkLoaded(); // The SDK completed while the slot was gone.
  view.rerender(<Banner />);
  await width();
  expect(postLoadPush).toHaveBeenCalledExactlyOnceWith(request);
  expect(scripts()).toHaveLength(1);
  view.rerender(<button>Play</button>);
  view.rerender(<Banner />);
  await width();
  expect(postLoadPush).toHaveBeenCalledTimes(1);
});

it("does not start an SDK when the effect is cleaned up before its microtask", async () => {
  const { attachAdMax } = await import("@/lib/admax");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const dispose = attachAdMax(host);
  dispose();
  await act(async () => {});
  expect(scripts()).toHaveLength(0);
  expect(window.admaxads).toBeUndefined();
  host.remove();
});

it("two simultaneous placements cannot register duplicate IDs", async () => {
  const { attachAdMax } = await import("@/lib/admax");
  const a = document.createElement("div");
  const b = document.createElement("div");
  document.body.append(a, b);
  const stopA = attachAdMax(a);
  const stopB = attachAdMax(b);
  await act(async () => {});
  expect(getArrayQueue()).toHaveLength(1);
  expect(a.querySelectorAll(".admax-ads")).toHaveLength(1);
  expect(b.querySelectorAll(".admax-ads")).toHaveLength(0);
  stopB();
  stopA();
  a.remove();
  b.remove();
});

it("shrink and restore during SDK loading do not keep a stale request", async () => {
  render(<Banner />);
  await width(320);
  await width(319);
  expect(getArrayQueue()).toHaveLength(0);
  expect(slot()).toBeNull();
  await width(320);
  expect(getArrayQueue()).toEqual([request]);
  expect(scripts()).toHaveLength(1);
});

it("SDK network failure is terminal and never prevents existing controls", async () => {
  const view = render(
    <>
      <button>Play</button>
      <Banner />
    </>,
  );
  await width();
  await act(async () => {
    scripts()[0].dispatchEvent(new Event("error"));
  });
  expect(getArrayQueue()).toHaveLength(0);
  expect(view.getByRole("button", { name: "Play" })).toBeTruthy();
  view.rerender(
    <>
      <button>Play</button>
      <Banner key="return" />
    </>,
  );
  await width();
  expect(scripts()).toHaveLength(1);
  expect(getArrayQueue()).toHaveLength(0);
});

it("post-load push failure stays isolated from the game and does not retry", async () => {
  const view = render(<Banner />);
  await width();
  view.rerender(<button>Play</button>);
  await sdkLoaded();
  postLoadPush.mockImplementation(() => {
    throw new Error("SDK push failure");
  });
  view.rerender(<Banner key="return" />);
  await width();
  expect(postLoadPush).toHaveBeenCalledTimes(1);
  view.rerender(<Banner key="again" />);
  await width();
  expect(postLoadPush).toHaveBeenCalledTimes(1);
});

it("disabled or ResizeObserver-unavailable placements never load the SDK", () => {
  const view = render(<Banner enabled={false} />);
  expect(view.container.innerHTML).toBe("");
  vi.stubGlobal("ResizeObserver", undefined);
  view.rerender(
    <>
      <button>Play</button>
      <Banner />
    </>,
  );
  expect(scripts()).toHaveLength(0);
  expect(view.getByRole("button", { name: "Play" })).toBeTruthy();
});

it("does not modify the top-level document through an iframe srcDoc", async () => {
  render(<Banner />);
  await width();
  expect(document.querySelector("iframe[srcdoc]")).toBeNull();
  expect(scripts()).toHaveLength(1);
  expect(scripts()[0].src).toBe(sdkUrl);
});
