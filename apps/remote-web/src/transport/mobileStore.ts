//! Mobile app navigation, persistent relay account state, push/live-update sync, and deep links.
import { create } from "zustand";

import { deviceName } from "~/lib/utils";
import {
  decideMobileHostRequest,
  DEFAULT_RELAY_URL,
  fetchMobileHostRequests,
  fetchMobileSession,
  mobileLogin,
  mobileLogin2fa,
  mobileLogout,
  mobileLogoutDevice,
  MobileRelayError,
  normalizeRelayUrl,
  parsePairingQrLink,
  registerMobilePushDevice,
  registerMobileLiveActivity,
  type MobileAccountSession,
  type MobileHostRequest,
  type MobilePushPreferences,
  type MobileTwoFactorChallenge,
} from "~/transport/cloud";
import { getOrCreateDeviceId, type ConnectionTarget } from "~/transport/link";
import {
  clearAgentNotifications,
  configureAgentNotifications,
  getInitialDeepLink,
  getNativePushInfo,
  isMobileApp,
  nativePlatform,
  requestNotificationPermission,
  secureGet,
  secureRemove,
  secureSet,
  setKeepAliveService,
  subscribeNativeEvents,
  type ParsedDeepLink,
} from "~/transport/runtime";

const RELAY_URL_KEY = "queryone:mobile:relay_url";
const ACCOUNT_TOKEN_KEY = "queryone:mobile:account_token";
const DIRECT_MACHINES_KEY = "queryone:mobile:direct_machines";
const PUSH_PREFS_KEY = "queryone:mobile:push_prefs";
const KEEP_ALIVE_KEY = "queryone:mobile:keep_alive";

export interface DirectMachine {
  lan?: boolean;
  relayUrl: string;
  machineId: string;
  name: string;
  pairedAtMs: number;
}

export interface ActiveMobileMachine {
  lan?: boolean;
  relayUrl: string;
  machineId: string;
  name: string;
  pairingCode?: string;
}

export type MobileView = "loading" | "connect" | "directory" | "workspace";

const DEFAULT_PUSH_PREFS: MobilePushPreferences = {
  liveActivitiesEnabled: true,
  notificationsEnabled: true,
  notifyOnApproval: true,
  notifyOnInput: true,
  notifyOnCompletion: true,
  notifyOnFailure: true,
  hideTitles: false,
};

function readDirectMachines(): DirectMachine[] {
  try {
    const raw = localStorage.getItem(DIRECT_MACHINES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as DirectMachine[]) : [];
  } catch {
    return [];
  }
}

function saveDirectMachines(list: DirectMachine[]) {
  try {
    localStorage.setItem(DIRECT_MACHINES_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage errors.
  }
}

function readPushPrefs(): MobilePushPreferences {
  try {
    const raw = localStorage.getItem(PUSH_PREFS_KEY);
    if (!raw) return { ...DEFAULT_PUSH_PREFS };
    return { ...DEFAULT_PUSH_PREFS, ...(JSON.parse(raw) as Partial<MobilePushPreferences>) };
  } catch {
    return { ...DEFAULT_PUSH_PREFS };
  }
}

function savePushPrefs(prefs: MobilePushPreferences) {
  try {
    localStorage.setItem(PUSH_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors.
  }
}

function readKeepAlive(): boolean {
  try {
    return localStorage.getItem(KEEP_ALIVE_KEY) === "1";
  } catch {
    return false;
  }
}

interface MobileStoreState {
  mobileMode: boolean;
  view: MobileView;
  relayUrl: string;
  accountToken: string | null;
  session: MobileAccountSession | null;
  challenge: MobileTwoFactorChallenge | null;
  hostRequests: MobileHostRequest[];
  directMachines: DirectMachine[];
  activeMachine: ActiveMobileMachine | null;
  pendingSessionId: string | null;
  pushPrefs: MobilePushPreferences;
  keepAliveEnabled: boolean;
  supportsLiveUpdateSettings: boolean;
  busy: boolean;
  error: string | null;

  initMobile: (
    onOpenWorkspace: (target: ConnectionTarget, sessionId?: string) => void,
  ) => Promise<void>;
  setRelayUrl: (url: string) => void;
  clearError: () => void;
  signIn: (relayUrl: string, email: string, password: string) => Promise<boolean>;
  verify2fa: (totpCode: string) => Promise<boolean>;
  cancel2fa: () => void;
  refreshDirectory: () => Promise<void>;
  signOut: () => Promise<void>;
  logoutRemoteDevice: (id: string) => Promise<void>;
  decideHost: (request: MobileHostRequest, approve: boolean) => Promise<void>;
  openMachine: (
    machine: ActiveMobileMachine,
    onOpenWorkspace: (target: ConnectionTarget, sessionId?: string) => void,
    sessionId?: string,
  ) => void;
  connectPairingUrl: (
    raw: string,
    onOpenWorkspace: (target: ConnectionTarget, sessionId?: string) => void,
  ) => boolean;
  leaveWorkspace: (onDisconnect: () => void) => void;
  removeDirectMachine: (relayUrl: string, machineId: string) => void;
  updatePushPrefs: (patch: Partial<MobilePushPreferences>) => Promise<void>;
  toggleKeepAlive: (enabled: boolean) => Promise<void>;
  syncNativePush: (observedPushToken?: string) => Promise<void>;
  clearPendingSessionId: () => void;
}

let unsubscribeNative: (() => void) | null = null;
let workspaceOpener: ((target: ConnectionTarget, sessionId?: string) => void) | null = null;

export const useMobileStore = create<MobileStoreState>((set, get) => ({
  mobileMode: isMobileApp(),
  view: isMobileApp() ? "loading" : "workspace",
  relayUrl: DEFAULT_RELAY_URL,
  accountToken: null,
  session: null,
  challenge: null,
  hostRequests: [],
  directMachines: readDirectMachines(),
  activeMachine: null,
  pendingSessionId: null,
  pushPrefs: readPushPrefs(),
  keepAliveEnabled: readKeepAlive(),
  supportsLiveUpdateSettings: false,
  busy: false,
  error: null,

  setRelayUrl: (relayUrl) => set({ relayUrl, error: null }),
  clearError: () => set({ error: null }),
  clearPendingSessionId: () => set({ pendingSessionId: null }),

  initMobile: async (onOpenWorkspace) => {
    workspaceOpener = onOpenWorkspace;
    if (!get().mobileMode) return;

    const [savedRelay, storedToken] = await Promise.all([
      secureGet(RELAY_URL_KEY),
      secureGet(ACCOUNT_TOKEN_KEY),
    ]);
    const savedOrigin = normalizeRelayUrl(savedRelay ?? "");
    const relayUrl = savedOrigin ?? DEFAULT_RELAY_URL;
    const savedToken = savedOrigin ? storedToken : null;
    if (storedToken && !savedOrigin) await secureRemove(ACCOUNT_TOKEN_KEY);
    set({ relayUrl, accountToken: savedToken });
    void getNativePushInfo().then(info => {
      set({ supportsLiveUpdateSettings: Boolean(info?.supportsLiveUpdateSettings) });
    });

    unsubscribeNative?.();
    unsubscribeNative = subscribeNativeEvents({
      onDeepLink: (link) => {
        void handleDeepLink(link);
      },
      onPushToken: (token) => {
        void get().syncNativePush(token);
      },
      onLiveActivityToken: (laToken) => {
        const st = get();
        if (st.accountToken) {
          void registerMobileLiveActivity(
            st.relayUrl,
            st.accountToken,
            getOrCreateDeviceId(),
            laToken,
          ).catch(() => {});
        }
      },
    });

    const handleDeepLink = async (link: ParsedDeepLink) => {
      const st = get();
      const matched = st.session?.environments.find((e) => e.id === link.machineId);
      const direct = st.directMachines.find((d) => d.machineId === link.machineId);
      const relayUrl = direct?.relayUrl ?? st.relayUrl;
      const name = matched?.name ?? direct?.name ?? link.machineId.slice(0, 8);
      if (workspaceOpener) {
        get().openMachine(
          { relayUrl, machineId: link.machineId, name },
          workspaceOpener,
          link.sessionId,
        );
      }
    };

    if (savedToken) {
      try {
        const session = await fetchMobileSession(relayUrl, savedToken);
        openDirectory(relayUrl, savedToken, session);
        void get().syncNativePush();
        const initialLink = await getInitialDeepLink();
        if (initialLink) {
          await handleDeepLink(initialLink);
        }
        return;
      } catch (err) {
        if (err instanceof MobileRelayError && err.status === 401) {
          await secureRemove(ACCOUNT_TOKEN_KEY);
          set({ accountToken: null, session: null });
        } else {
          // Offline but still holding a persisted token: show directory with retry.
          set({
            view: "directory",
            error: err instanceof Error ? err.message : "Network error",
          });
          const initialLink = await getInitialDeepLink();
          if (initialLink) await handleDeepLink(initialLink);
          return;
        }
      }
    }

    const direct = get().directMachines;
    const initialLink = await getInitialDeepLink();
    if (initialLink) {
      await handleDeepLink(initialLink);
      return;
    }
    set({ view: direct.length > 0 ? "directory" : "connect" });
  },

  signIn: async (rawRelayUrl, email, password) => {
    const relayUrl = normalizeRelayUrl(rawRelayUrl);
    if (!relayUrl) {
      set({ error: "invalid_relay" });
      return false;
    }
    set({ busy: true, error: null, relayUrl });
    await secureSet(RELAY_URL_KEY, relayUrl);
    try {
      const platform = nativePlatform();
      const label = deviceName(navigator.userAgent);
      const res = await mobileLogin(relayUrl, email, password, platform, label);
      if (res.kind === "2fa") {
        set({ busy: false, challenge: res.challenge });
        return true;
      }
      await secureSet(ACCOUNT_TOKEN_KEY, res.token);
      openDirectory(relayUrl, res.token, res.session);
      void requestNotificationPermission().finally(() => void get().syncNativePush());
      return true;
    } catch (err) {
      set({
        busy: false,
        error: err instanceof Error ? err.message : "Login failed",
      });
      return false;
    }
  },

  verify2fa: async (totpCode) => {
    const { relayUrl, challenge } = get();
    if (!challenge) return false;
    set({ busy: true, error: null });
    try {
      const res = await mobileLogin2fa(relayUrl, challenge.temp_token, totpCode);
      await secureSet(ACCOUNT_TOKEN_KEY, res.token);
      openDirectory(relayUrl, res.token, res.session);
      void requestNotificationPermission().finally(() => void get().syncNativePush());
      return true;
    } catch (err) {
      set({
        busy: false,
        error: err instanceof Error ? err.message : "2FA failed",
      });
      return false;
    }
  },

  cancel2fa: () => set({ challenge: null, error: null }),

  refreshDirectory: async () => {
    const { relayUrl, accountToken } = get();
    if (!accountToken) return;
    set({ busy: true, error: null });
    try {
      const [session, hostRequests] = await Promise.all([
        fetchMobileSession(relayUrl, accountToken),
        fetchMobileHostRequests(relayUrl, accountToken).catch(() => []),
      ]);
      set({ session, hostRequests, busy: false });
      void get().syncNativePush();
    } catch (err) {
      if (err instanceof MobileRelayError && err.status === 401) {
        await secureRemove(ACCOUNT_TOKEN_KEY);
        await clearAgentNotifications();
        set({
          accountToken: null,
          session: null,
          hostRequests: [],
          busy: false,
          view: "connect",
        });
        return;
      }
      set({ busy: false, error: err instanceof Error ? err.message : "Refresh failed" });
    }
  },

  signOut: async () => {
    const { relayUrl, accountToken, directMachines } = get();
    set({ busy: true });
    if (accountToken) {
      await mobileLogout(relayUrl, accountToken).catch(() => {});
    }
    await secureRemove(ACCOUNT_TOKEN_KEY);
    await clearAgentNotifications();
    await setKeepAliveService({
      enabled: false,
      relayUrl,
      bearerToken: "",
      deviceId: getOrCreateDeviceId(),
      accountHash: "",
    });
    set({
      busy: false,
      accountToken: null,
      session: null,
      hostRequests: [],
      challenge: null,
      view: directMachines.length > 0 ? "directory" : "connect",
    });
  },

  logoutRemoteDevice: async (id) => {
    const { relayUrl, accountToken } = get();
    if (!accountToken) return;
    await mobileLogoutDevice(relayUrl, accountToken, id);
    await get().refreshDirectory();
  },

  decideHost: async (request, approve) => {
    const { relayUrl, accountToken } = get();
    if (!accountToken) return;
    set({ busy: true, error: null });
    try {
      await decideMobileHostRequest(relayUrl, accountToken, request, approve);
      await get().refreshDirectory();
    } catch (err) {
      set({ busy: false, error: err instanceof Error ? err.message : "Action failed" });
    }
  },

  openMachine: (machine, onOpenWorkspace, sessionId) => {
    const { relayUrl, accountToken } = get();
    const accountBearer = !machine.lan && machine.relayUrl === relayUrl ? accountToken ?? undefined : undefined;
    set({
      activeMachine: machine,
      pendingSessionId: sessionId ?? null,
      view: "workspace",
    });
    onOpenWorkspace(
      {
        mode: "mobile",
        relayUrl: machine.relayUrl,
        machineId: machine.machineId,
        lan: machine.lan,
        pairingCode: machine.pairingCode,
        accountBearer,
      },
      sessionId,
    );
  },

  connectPairingUrl: (raw, onOpenWorkspace) => {
    const parsed = parsePairingQrLink(raw);
    if (!parsed) {
      set({ error: "invalid_qr" });
      return false;
    }
    const existing = get().directMachines.filter(
      (m) => !(m.relayUrl === parsed.relayUrl && m.machineId === parsed.machineId),
    );
    const label = parsed.lan ? parsed.machineId : parsed.machineId.slice(0, 8);
    const nextDirect: DirectMachine[] = [
      {
        relayUrl: parsed.relayUrl,
        machineId: parsed.machineId,
        name: label,
        lan: parsed.lan,
        pairedAtMs: Date.now(),
      },
      ...existing,
    ];
    saveDirectMachines(nextDirect);
    set({ directMachines: nextDirect, error: null });
    get().openMachine(
      {
        relayUrl: parsed.relayUrl,
        machineId: parsed.machineId,
        name: label,
        lan: parsed.lan,
        pairingCode: parsed.code,
      },
      onOpenWorkspace,
    );
    return true;
  },

  leaveWorkspace: (onDisconnect) => {
    onDisconnect();
    const { accountToken, directMachines } = get();
    set({
      activeMachine: null,
      pendingSessionId: null,
      view: accountToken || directMachines.length > 0 ? "directory" : "connect",
    });
    if (accountToken) {
      void get().refreshDirectory();
    }
  },

  removeDirectMachine: (relayUrl, machineId) => {
    const next = get().directMachines.filter(
      (m) => !(m.relayUrl === relayUrl && m.machineId === machineId),
    );
    saveDirectMachines(next);
    set({
      directMachines: next,
      view: !get().accountToken && next.length === 0 ? "connect" : get().view,
    });
  },

  updatePushPrefs: async (patch) => {
    const next = { ...get().pushPrefs, ...patch };
    savePushPrefs(next);
    set({ pushPrefs: next });
    if (next.notificationsEnabled || next.liveActivitiesEnabled) {
      await requestNotificationPermission();
    }
    await get().syncNativePush();
  },

  toggleKeepAlive: async (enabled) => {
    try {
      localStorage.setItem(KEEP_ALIVE_KEY, enabled ? "1" : "0");
    } catch {
      // Ignore storage errors.
    }
    set({ keepAliveEnabled: enabled });
    if (enabled) {
      await requestNotificationPermission();
    }
    await get().syncNativePush();
  },

  syncNativePush: async (observedPushToken) => {
    const { relayUrl, accountToken, session, pushPrefs, keepAliveEnabled } = get();
    if (!accountToken || !session) return;
    const deviceId = getOrCreateDeviceId();
    const info = await getNativePushInfo();
    const platform = info?.platform ?? (nativePlatform() === "ios" ? "ios" : "android");
    await configureAgentNotifications({
      deviceId,
      accountHash: session.account_hash,
      scheme: "queryone",
      ongoingEnabled: pushPrefs.liveActivitiesEnabled,
    });
    await setKeepAliveService({
      enabled: keepAliveEnabled && platform === "android",
      relayUrl,
      bearerToken: accountToken,
      deviceId,
      accountHash: session.account_hash,
    });
    await registerMobilePushDevice(relayUrl, accountToken, {
      deviceId,
      platform,
      osVersion: info?.osVersion ?? 36,
      appVersion: info?.appVersion ?? "1.0.0",
      bundleId: info?.bundleId ?? "com.queryone.remote",
      apsEnvironment: info?.apsEnvironment ?? null,
      pushToken: observedPushToken ?? info?.pushToken ?? null,
      preferences: pushPrefs,
    }).catch(() => {});
  },
}));


// Pairing approvals are optional. A late response must never repopulate a signed-out or refreshed directory.
function openDirectory(relayUrl: string, accountToken: string, session: MobileAccountSession) {
  useMobileStore.setState({
    busy: false, accountToken, session, challenge: null, hostRequests: [], view: "directory", error: null,
  });
  void fetchMobileHostRequests(relayUrl, accountToken).then(hostRequests => {
    const state = useMobileStore.getState();
    if (state.session === session && state.accountToken === accountToken && state.relayUrl === relayUrl) {
      useMobileStore.setState({ hostRequests });
    }
  }).catch(() => {});
}
