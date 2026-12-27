//! Verifies the mobile launch path with independently delayed native and relay calls.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useMobileStore as store } from "./mobileStore";

beforeEach(() => {
  store.setState({ ...store.getInitialState(), mobileMode: true, view: "loading", syncNativePush: vi.fn() }, true);
});
afterEach(() => {
  vi.unstubAllGlobals();
  store.setState(store.getInitialState(), true);
});

function native(token: string | null) {
  const secureGet = vi.fn(async ({key}: {key: string}) => ({value: key.endsWith("account_token") ? token : "https://relay.example"}));
  const getInitialDeepLink = vi.fn(async () => ({url:null}));
  const bridge = { secureGet, getInitialDeepLink, getPushInfo: vi.fn(async () => ({})) };
  vi.stubGlobal("window", { Capacitor: { Plugins: { QueryOneNative: bridge } } });
  return bridge;
}

test("pairing opens without waiting for notification settings and starts both credential reads together", async () => {
  const bridge = native(null);
  bridge.getPushInfo.mockReturnValue(new Promise(() => {}));
  const pending = store.getState().initMobile(vi.fn());
  expect(bridge.secureGet).toHaveBeenCalledTimes(2);
  await pending;
  expect(store.getState().view).toBe("connect");
});

test.each([false,true])("the directory opens before pending host requests and only the original account sees them (switched %s)", async (switched) => {
  native("account-a");
  let finish!: (r:Response) => void;
  const request = new Promise<Response>(resolve => {finish = resolve});
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({environments:[]})).mockReturnValueOnce(request));
  const pending = store.getState().initMobile(vi.fn());
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(store.getState().view).toBe("directory");
  if (switched) store.setState({accountToken:"account-b", session:null});
  finish(Response.json({requests:[{requestId:"first",environmentPublicKey:"",status:"pending",expiresAt:"2099-01-01T00:00:00Z"}]}));
  await pending;
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(store.getState().hostRequests.map(row => row.requestId)).toEqual(switched ? [] : ["first"]);
});

test.each([
  ["https://relay.example", "account-a"],
  ["https://other.example", undefined],
  ["https://relay.example:8443", undefined],
  ["http://127.0.0.1:8787", undefined],
])("pairing with %s only uses a bearer issued for that origin", (origin, bearer) => {
  store.setState({ relayUrl: "https://relay.example", accountToken: "account-a" });
  const open = vi.fn();
  expect(store.getState().connectPairingUrl(origin + "/m/m0123456789abcdef/#test", open)).toBe(true);
  expect(open.mock.calls[0][0].pairingCode).toBe("test");
  expect(open.mock.calls[0][0].accountBearer).toBe(bearer);
});

test("a saved token with no valid relay never goes to the default server", async () => {
  const bridge = native("account-a");
  bridge.secureGet.mockImplementation(async ({key}) => ({value: key.endsWith("account_token") ? "account-a" : null}));
  const fetch = vi.fn().mockResolvedValue(Response.json({environments:[]}));
  vi.stubGlobal("fetch", fetch);
  await store.getState().initMobile(vi.fn());
  expect(fetch).not.toHaveBeenCalled();
  expect(store.getState().accountToken).toBeNull();
});

test("direct LAN pairing never passes a cloud login to the computer", () => {
  const relayUrl = "http://192.168.1.2:51123";
  store.setState({ relayUrl, accountToken: "private" });
  const open = vi.fn();
  expect(store.getState().connectPairingUrl(relayUrl + "/#ABC123DEF456", open)).toBe(true);
  expect(open.mock.calls[0][0].accountBearer).toBeUndefined();
  expect(store.getState().directMachines[0].name).toBe("192.168.1.2:51123");
  expect(JSON.stringify(store.getState().directMachines)).not.toContain("ABC123DEF456");
});
