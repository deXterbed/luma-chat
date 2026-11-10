import {
  useSettingsStore,
  SETTING_KEYS,
  SETTINGS_DEFAULTS,
} from "./settingsStore";
import { db } from "../lib/db";
import { applyTheme } from "../theme";

// Mock the DB layer — settings store talks to it on every set, and the
// `hydrate` flow is the most interesting thing under test.
vi.mock("../lib/db", () => ({
  db: {
    loadSettings: vi.fn().mockResolvedValue({}),
    saveSetting: vi.fn().mockResolvedValue(undefined),
  },
}));

// Spy on `applyTheme` so we can assert the DOM side effect without actually
// poking the document (jsdom would work too, but this is more direct).
vi.mock("../theme", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, applyTheme: vi.fn() };
});

// jsdom doesn't ship with a working `localStorage` by default. The
// settings store reads a legacy `luma:theme` key for one-time migration
// from pre-settings-page builds, so we provide a minimal in-memory
// shim that the migration tests can poke.
const _localStore = new Map();
const _localStorageStub = {
  getItem: (k) => (_localStore.has(k) ? _localStore.get(k) : null),
  setItem: (k, v) => _localStore.set(k, String(v)),
  removeItem: (k) => _localStore.delete(k),
  clear: () => _localStore.clear(),
  key: (i) => Array.from(_localStore.keys())[i] ?? null,
  get length() {
    return _localStore.size;
  },
};
Object.defineProperty(window, "localStorage", {
  value: _localStorageStub,
  writable: true,
  configurable: true,
});

describe("settingsStore", () => {
  let store;

  beforeEach(() => {
    store = useSettingsStore;
    // Hard reset between tests. Don't rely on `setState` here because the
    // store's actions write to `db` — we want a clean mock call list too.
    db.loadSettings.mockReset().mockResolvedValue({});
    db.saveSetting.mockReset().mockResolvedValue(undefined);
    applyTheme.mockClear();
    // Reset every persisted key, not just the few a given test happens to
    // touch — a setter test that leaves `numCtx` raised would otherwise leak
    // into the next one.
    store.setState({ ...SETTINGS_DEFAULTS, hydrated: false });
    // Clear the legacy localStorage hint so migration tests are isolated.
    if (window.localStorage) window.localStorage.removeItem("luma:theme");
  });

  describe("initial state", () => {
    it("starts with hydrated=false", () => {
      expect(store.getState().hydrated).toBe(false);
    });

    it("has a hardcoded default theme", () => {
      // Whatever the OS preference is, the store must start with a
      // concrete value — never null/undefined.
      expect(["dark", "light"]).toContain(store.getState().theme);
    });

    it("has a hardcoded default model", () => {
      expect(store.getState().defaultModel).toBe("minimax-m3:cloud");
    });

    it("has web search default off", () => {
      expect(store.getState().webSearchDefault).toBe(false);
    });

    // `resetToDefaults` iterates `SETTINGS_DEFAULTS` and writes each key, so
    // the two tables have to describe the same set of settings. They are
    // hand-maintained, so pin the invariant: a key added to one without the
    // other fails here instead of silently escaping the reset.
    it("has a default for every persisted key, and no extras", () => {
      expect(Object.keys(SETTINGS_DEFAULTS).sort()).toEqual(
        Object.values(SETTING_KEYS).sort(),
      );
    });
  });

  describe("setTheme", () => {
    it("accepts 'dark' and 'light'", () => {
      store.getState().setTheme("dark");
      expect(store.getState().theme).toBe("dark");
      store.getState().setTheme("light");
      expect(store.getState().theme).toBe("light");
    });

    it("ignores invalid values", () => {
      store.getState().setTheme("neon");
      expect(store.getState().theme).toBe("dark");
      store.getState().setTheme(undefined);
      expect(store.getState().theme).toBe("dark");
    });

    it("calls applyTheme for the new value", () => {
      applyTheme.mockClear();
      store.getState().setTheme("light");
      expect(applyTheme).toHaveBeenCalledWith("light");
    });

    it("persists to SQLite", () => {
      store.getState().setTheme("light");
      expect(db.saveSetting).toHaveBeenCalledWith(SETTING_KEYS.theme, "light");
    });
  });

  describe("toggleTheme", () => {
    it("flips dark to light", () => {
      store.setState({ theme: "dark" });
      store.getState().toggleTheme();
      expect(store.getState().theme).toBe("light");
    });

    it("flips light to dark", () => {
      store.setState({ theme: "light" });
      store.getState().toggleTheme();
      expect(store.getState().theme).toBe("dark");
    });
  });

  describe("setDefaultModel", () => {
    it("trims whitespace and persists", () => {
      store.getState().setDefaultModel("  llama3.1:8b  ");
      expect(store.getState().defaultModel).toBe("llama3.1:8b");
      expect(db.saveSetting).toHaveBeenCalledWith(
        SETTING_KEYS.defaultModel,
        "llama3.1:8b",
      );
    });

    it("rejects empty / whitespace-only input", () => {
      store.setState({ defaultModel: "previous" });
      store.getState().setDefaultModel("   ");
      expect(store.getState().defaultModel).toBe("previous");
      expect(db.saveSetting).not.toHaveBeenCalled();
    });

    it("rejects null/undefined", () => {
      store.setState({ defaultModel: "previous" });
      store.getState().setDefaultModel(null);
      expect(store.getState().defaultModel).toBe("previous");
    });
  });

  describe("setWebSearchDefault", () => {
    it("turns on and persists 'true'", () => {
      store.getState().setWebSearchDefault(true);
      expect(store.getState().webSearchDefault).toBe(true);
      expect(db.saveSetting).toHaveBeenCalledWith(
        SETTING_KEYS.webSearchDefault,
        "true",
      );
    });

    it("turns off and persists 'false'", () => {
      store.setState({ webSearchDefault: true });
      store.getState().setWebSearchDefault(false);
      expect(store.getState().webSearchDefault).toBe(false);
      expect(db.saveSetting).toHaveBeenCalledWith(
        SETTING_KEYS.webSearchDefault,
        "false",
      );
    });

    it("coerces truthy/falsy values", () => {
      store.getState().setWebSearchDefault("yes");
      expect(store.getState().webSearchDefault).toBe(true);
      store.getState().setWebSearchDefault(0);
      expect(store.getState().webSearchDefault).toBe(false);
    });
  });

  describe("resetToDefaults", () => {
    // Every persisted key at a value that differs from its default, so a key
    // the reset forgets can't pass by already holding the right value.
    const nonDefaultState = () => ({
      theme: SETTINGS_DEFAULTS.theme === "dark" ? "light" : "dark",
      defaultModel: "some-other-model",
      webSearchDefault: !SETTINGS_DEFAULTS.webSearchDefault,
      toolCallLimit: SETTINGS_DEFAULTS.toolCallLimit + 5,
      searchProvider:
        SETTINGS_DEFAULTS.searchProvider === "ollama" ? "duckduckgo" : "ollama",
      ollamaApiKey: "sk-test-key",
      ollamaUrl: "http://gpu-box:11434",
      numCtx: SETTINGS_DEFAULTS.numCtx + 1024,
      temperature: 1.9,
      projectRemoteNoticeAck: !SETTINGS_DEFAULTS.projectRemoteNoticeAck,
      agentLogEnabled: !SETTINGS_DEFAULTS.agentLogEnabled,
    });

    const stateOfSettings = () =>
      Object.fromEntries(
        Object.keys(SETTINGS_DEFAULTS).map((k) => [k, store.getState()[k]]),
      );

    const expectedPersisted = () =>
      Object.fromEntries(
        Object.entries(SETTINGS_DEFAULTS).map(([k, v]) => [k, String(v)]),
      );

    it("restores every persisted setting in state and in SQLite", () => {
      store.setState(nonDefaultState());
      applyTheme.mockClear();
      db.saveSetting.mockClear();

      store.getState().resetToDefaults();

      // One assertion per table, so a missed key is named in the diff.
      expect(stateOfSettings()).toEqual(SETTINGS_DEFAULTS);
      expect(Object.fromEntries(db.saveSetting.mock.calls)).toEqual(
        expectedPersisted(),
      );
      expect(applyTheme).toHaveBeenCalledWith(SETTINGS_DEFAULTS.theme);
    });

    // The symptom the old hand-written reset produced: the settings page
    // showed defaults, then the next launch read the un-reset values back
    // out of SQLite. So SQLite has to be modelled as it really behaves —
    // the reset overwrites keys, it doesn't clear the table.
    it("stays reset across a relaunch", async () => {
      const storedBeforeReset = Object.fromEntries(
        Object.entries(nonDefaultState()).map(([k, v]) => [k, String(v)]),
      );

      // Launch one: the app boots with the user's values (nothing is default).
      db.loadSettings.mockResolvedValue(storedBeforeReset);
      store.setState({ hydrated: false });
      await store.getState().hydrate();
      expect(stateOfSettings()).not.toEqual(SETTINGS_DEFAULTS);

      // The user clicks "Reset to defaults". Whatever the reset writes lands
      // on top of what was already stored; anything it skips stays as it was.
      db.saveSetting.mockClear();
      store.getState().resetToDefaults();
      const storedAfterReset = {
        ...storedBeforeReset,
        ...Object.fromEntries(db.saveSetting.mock.calls),
      };

      // Launch two: a fresh process reads whatever SQLite ended up holding.
      db.loadSettings.mockResolvedValue(storedAfterReset);
      store.setState({ hydrated: false });
      await store.getState().hydrate();

      expect(stateOfSettings()).toEqual(SETTINGS_DEFAULTS);
    });
  });

  describe("setToolCallLimit", () => {
    it("persists a round count", () => {
      store.getState().setToolCallLimit(5);
      expect(store.getState().toolCallLimit).toBe(5);
      expect(db.saveSetting).toHaveBeenCalledWith(
        SETTING_KEYS.toolCallLimit,
        "5",
      );
    });

    it("falls back to 0 (unlimited) for negatives and garbage", () => {
      store.getState().setToolCallLimit(-3);
      expect(store.getState().toolCallLimit).toBe(0);
      store.getState().setToolCallLimit("lots");
      expect(store.getState().toolCallLimit).toBe(0);
    });
  });

  describe("setSearchProvider", () => {
    it("accepts a known provider and persists it", () => {
      store.getState().setSearchProvider("ollama");
      expect(store.getState().searchProvider).toBe("ollama");
      expect(db.saveSetting).toHaveBeenCalledWith(
        SETTING_KEYS.searchProvider,
        "ollama",
      );
    });

    it("falls back to the default for an unknown provider", () => {
      store.getState().setSearchProvider("bing");
      expect(store.getState().searchProvider).toBe(
        SETTINGS_DEFAULTS.searchProvider,
      );
    });
  });

  describe("setOllamaApiKey", () => {
    it("trims and persists the key", () => {
      store.getState().setOllamaApiKey("  sk-abc  ");
      expect(store.getState().ollamaApiKey).toBe("sk-abc");
      expect(db.saveSetting).toHaveBeenCalledWith(
        SETTING_KEYS.ollamaApiKey,
        "sk-abc",
      );
    });

    it("clears with empty input", () => {
      store.setState({ ollamaApiKey: "sk-abc" });
      store.getState().setOllamaApiKey(null);
      expect(store.getState().ollamaApiKey).toBe("");
      expect(db.saveSetting).toHaveBeenCalledWith(SETTING_KEYS.ollamaApiKey, "");
    });
  });

  describe("setOllamaUrl", () => {
    it("trims and persists the server URL", () => {
      store.getState().setOllamaUrl("  http://gpu-box:11434  ");
      expect(store.getState().ollamaUrl).toBe("http://gpu-box:11434");
      expect(db.saveSetting).toHaveBeenCalledWith(
        SETTING_KEYS.ollamaUrl,
        "http://gpu-box:11434",
      );
    });
  });

  describe("setNumCtx", () => {
    it("persists a value inside the supported range", () => {
      store.getState().setNumCtx(32768);
      expect(store.getState().numCtx).toBe(32768);
      expect(db.saveSetting).toHaveBeenCalledWith(SETTING_KEYS.numCtx, "32768");
    });

    it("clamps below 2048 and above 131072", () => {
      store.getState().setNumCtx(512);
      expect(store.getState().numCtx).toBe(2048);
      store.getState().setNumCtx(1_000_000);
      expect(store.getState().numCtx).toBe(131072);
    });

    it("falls back to the default for garbage", () => {
      store.getState().setNumCtx("wide");
      expect(store.getState().numCtx).toBe(SETTINGS_DEFAULTS.numCtx);
    });
  });

  describe("setTemperature", () => {
    it("parses a string and persists it", () => {
      store.getState().setTemperature("1.25");
      expect(store.getState().temperature).toBe(1.25);
      expect(db.saveSetting).toHaveBeenCalledWith(
        SETTING_KEYS.temperature,
        "1.25",
      );
    });

    it("clamps to 0..2", () => {
      store.getState().setTemperature(-1);
      expect(store.getState().temperature).toBe(0);
      store.getState().setTemperature(9);
      expect(store.getState().temperature).toBe(2);
    });

    it("falls back to the default for garbage", () => {
      store.getState().setTemperature("warm");
      expect(store.getState().temperature).toBe(SETTINGS_DEFAULTS.temperature);
    });
  });

  describe("ackProjectRemoteNotice", () => {
    it("records the acknowledgement", () => {
      store.getState().ackProjectRemoteNotice();
      expect(store.getState().projectRemoteNoticeAck).toBe(true);
      expect(db.saveSetting).toHaveBeenCalledWith(
        SETTING_KEYS.projectRemoteNoticeAck,
        "true",
      );
    });
  });

  describe("setAgentLogEnabled", () => {
    it("persists on and off", () => {
      store.getState().setAgentLogEnabled(true);
      expect(store.getState().agentLogEnabled).toBe(true);
      expect(db.saveSetting).toHaveBeenCalledWith(
        SETTING_KEYS.agentLogEnabled,
        "true",
      );

      store.getState().setAgentLogEnabled(0);
      expect(store.getState().agentLogEnabled).toBe(false);
      expect(db.saveSetting).toHaveBeenCalledWith(
        SETTING_KEYS.agentLogEnabled,
        "false",
      );
    });
  });

  describe("hydrate", () => {
    it("reads from db.loadSettings and flips hydrated", async () => {
      db.loadSettings.mockResolvedValue({
        [SETTING_KEYS.theme]: "light",
        [SETTING_KEYS.defaultModel]: "qwen2.5:7b",
        [SETTING_KEYS.webSearchDefault]: "true",
      });

      await store.getState().hydrate();

      expect(store.getState().theme).toBe("light");
      expect(store.getState().defaultModel).toBe("qwen2.5:7b");
      expect(store.getState().webSearchDefault).toBe(true);
      expect(store.getState().hydrated).toBe(true);
      expect(applyTheme).toHaveBeenCalledWith("light");
    });

    it("falls back to defaults when DB returns empty", async () => {
      db.loadSettings.mockResolvedValue({});

      await store.getState().hydrate();

      expect(store.getState().theme).toBe("dark");
      expect(store.getState().defaultModel).toBe("minimax-m3:cloud");
      expect(store.getState().webSearchDefault).toBe(false);
      expect(store.getState().hydrated).toBe(true);
    });

    it("ignores invalid theme values and keeps the default", async () => {
      db.loadSettings.mockResolvedValue({ [SETTING_KEYS.theme]: "neon" });

      await store.getState().hydrate();

      expect(store.getState().theme).toBe("dark");
    });

    it("ignores empty/non-string defaultModel and keeps the default", async () => {
      db.loadSettings.mockResolvedValue({
        [SETTING_KEYS.defaultModel]: "   ",
      });

      await store.getState().hydrate();

      expect(store.getState().defaultModel).toBe("minimax-m3:cloud");
    });

    it("treats webSearchDefault as off unless literally 'true'", async () => {
      db.loadSettings.mockResolvedValue({
        [SETTING_KEYS.webSearchDefault]: "1",
      });
      await store.getState().hydrate();
      expect(store.getState().webSearchDefault).toBe(false);

      db.loadSettings.mockResolvedValue({
        [SETTING_KEYS.webSearchDefault]: "true",
      });
      await store.getState().hydrate();
      expect(store.getState().webSearchDefault).toBe(true);
    });

    it("migrates a legacy localStorage theme into SQLite on first run", async () => {
      // Simulate a pre-settings build: DB has nothing, but legacy
      // localStorage has the user's old theme choice.
      db.loadSettings.mockResolvedValue({});
      window.localStorage.setItem("luma:theme", "light");

      await store.getState().hydrate();

      expect(store.getState().theme).toBe("light");
      expect(applyTheme).toHaveBeenCalledWith("light");
      // The migration writes the legacy value to SQLite so we can drop
      // the localStorage fallback in a future release.
      expect(db.saveSetting).toHaveBeenCalledWith(SETTING_KEYS.theme, "light");
    });

    it("does NOT migrate when SQLite already has a theme", async () => {
      // If SQLite has the authoritative value, the localStorage hint is
      // ignored — prevents stale data from clobbering newer state.
      db.loadSettings.mockResolvedValue({ [SETTING_KEYS.theme]: "dark" });
      window.localStorage.setItem("luma:theme", "light");

      await store.getState().hydrate();

      expect(store.getState().theme).toBe("dark");
      // No `saveSetting` for theme — we didn't migrate.
      expect(db.saveSetting).not.toHaveBeenCalledWith(
        SETTING_KEYS.theme,
        "light",
      );
    });

    it("ignores a garbage localStorage value", async () => {
      db.loadSettings.mockResolvedValue({});
      window.localStorage.setItem("luma:theme", "magenta");

      await store.getState().hydrate();

      expect(store.getState().theme).toBe("dark");
      expect(db.saveSetting).not.toHaveBeenCalled();
    });

    it("parses and clamps the numeric settings", async () => {
      db.loadSettings.mockResolvedValue({
        [SETTING_KEYS.numCtx]: "999999",
        [SETTING_KEYS.temperature]: "1.25",
        [SETTING_KEYS.toolCallLimit]: "6",
      });

      await store.getState().hydrate();

      expect(store.getState().numCtx).toBe(131072);
      expect(store.getState().temperature).toBe(1.25);
      expect(store.getState().toolCallLimit).toBe(6);
    });

    it("keeps the defaults when the stored numbers are garbage", async () => {
      db.loadSettings.mockResolvedValue({
        [SETTING_KEYS.numCtx]: "lots",
        [SETTING_KEYS.temperature]: "hot",
        [SETTING_KEYS.toolCallLimit]: "many",
      });

      await store.getState().hydrate();

      expect(store.getState().numCtx).toBe(SETTINGS_DEFAULTS.numCtx);
      expect(store.getState().temperature).toBe(SETTINGS_DEFAULTS.temperature);
      expect(store.getState().toolCallLimit).toBe(
        SETTINGS_DEFAULTS.toolCallLimit,
      );
    });

    it("validates the stored search provider", async () => {
      db.loadSettings.mockResolvedValue({
        [SETTING_KEYS.searchProvider]: "ollama",
      });
      await store.getState().hydrate();
      expect(store.getState().searchProvider).toBe("ollama");

      db.loadSettings.mockResolvedValue({
        [SETTING_KEYS.searchProvider]: "ask-jeeves",
      });
      await store.getState().hydrate();
      expect(store.getState().searchProvider).toBe(
        SETTINGS_DEFAULTS.searchProvider,
      );
    });

    it("keeps the defaults when the stored strings aren't strings", async () => {
      // Rust only ever writes strings, but a hand-edited row is possible and
      // must not put a number into `ollamaUrl`.
      db.loadSettings.mockResolvedValue({
        [SETTING_KEYS.ollamaApiKey]: 42,
        [SETTING_KEYS.ollamaUrl]: null,
      });

      await store.getState().hydrate();

      expect(store.getState().ollamaApiKey).toBe(
        SETTINGS_DEFAULTS.ollamaApiKey,
      );
      expect(store.getState().ollamaUrl).toBe(SETTINGS_DEFAULTS.ollamaUrl);
    });

    it("treats the boolean flags as off unless literally 'true'", async () => {
      db.loadSettings.mockResolvedValue({
        [SETTING_KEYS.agentLogEnabled]: "1",
        [SETTING_KEYS.projectRemoteNoticeAck]: "true",
      });

      await store.getState().hydrate();

      expect(store.getState().agentLogEnabled).toBe(false);
      expect(store.getState().projectRemoteNoticeAck).toBe(true);
    });

    it("propagates db.loadSettings errors (caller catches)", async () => {
      // The store doesn't swallow DB errors — `useDbInit` wraps the
      // call in try/catch and falls back to in-memory defaults. This
      // contract (rethrow) is worth pinning down.
      db.loadSettings.mockRejectedValue(new Error("sqlite broken"));

      await expect(store.getState().hydrate()).rejects.toThrow("sqlite broken");
      // The store stays pre-hydration; the catch in useDbInit is what
      // keeps the app usable.
      expect(store.getState().hydrated).toBe(false);
    });
  });
});
