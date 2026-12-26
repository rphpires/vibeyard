import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockClipboardWrite = vi.fn().mockResolvedValue(undefined);
// Terminal copies go through the main process, not navigator.clipboard (#160).
const mockVibeyardClipboardWrite = vi.fn().mockResolvedValue(undefined);
const mockPtyWrite = vi.fn();

class FakeTerminal {
  cols = 120;
  rows = 30;
  options: Record<string, unknown>;
  private keyHandler: ((e: KeyboardEvent) => boolean) | null = null;
  private _selection = '';

  constructor(options: Record<string, unknown> = {}) {
    this.options = options;
  }

  loadAddon(): void {}
  attachCustomKeyEventHandler(handler: (e: KeyboardEvent) => boolean): void {
    this.keyHandler = handler;
  }
  simulateKey(event: Partial<KeyboardEvent>): boolean {
    return this.keyHandler ? this.keyHandler(event as KeyboardEvent) : true;
  }
  getSelection(): string { return this._selection; }
  setSelection(s: string): void { this._selection = s; }
  onSelectionChange(_listener: () => void): { dispose(): void } { return { dispose() {} }; }
  parser = { registerOscHandler: () => ({ dispose() {} }) };
  onData(_cb: (data: string) => void): void {}
  open(): void {}
  write(): void {}
  focus(): void {}
  dispose(): void {}
}

vi.mock('@xterm/xterm', () => ({ Terminal: FakeTerminal }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit(): void {} } }));
vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class {
    onContextLoss = (_: () => void) => ({ dispose() {} });
    dispose() {}
  },
}));
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class {} }));

const mockStateOn = vi.fn();

vi.mock('../state.js', () => ({
  appState: {
    projects: [],
    activeProject: null,
    preferences: { theme: 'dark' },
    on: (...args: unknown[]) => mockStateOn(...args),
    setTerminalPanelOpen: vi.fn(),
    setTerminalPanelHeight: vi.fn(),
  },
}));

vi.mock('./terminal-pane.js', () => ({ fitAllVisible: vi.fn() }));
vi.mock('./search-bar.js', () => ({ destroySearchBar: vi.fn(), hideSearchBar: vi.fn() }));
vi.mock('../shortcuts.js', () => ({
  shortcutManager: { getKeys: vi.fn(() => []) },
  displayKeys: vi.fn(() => ''),
}));

class FakeEl {
  style: Record<string, string> = {};
  classList = { add: vi.fn(), remove: vi.fn(), contains: vi.fn(() => false) };
  children: FakeEl[] = [];
  offsetHeight = 200;

  addEventListener(): void {}
  appendChild(child: FakeEl): FakeEl { this.children.push(child); return child; }
  contains(): boolean { return false; }
  querySelector(): null { return null; }
  observe(): void {}
}

function makeFakeDocument() {
  const els = new Map<string, FakeEl>();
  return {
    getElementById: (id: string) => {
      if (!els.has(id)) els.set(id, new FakeEl());
      return els.get(id)!;
    },
    createElement: () => new FakeEl(),
    addEventListener: vi.fn(),
    body: new FakeEl(),
  };
}

describe('project-terminal Ctrl+Shift+C clipboard copy', () => {
  let stateHandlers: Record<string, (() => void)[]>;

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();

    stateHandlers = {};
    mockStateOn.mockImplementation((event: string, cb: () => void) => {
      if (!stateHandlers[event]) stateHandlers[event] = [];
      stateHandlers[event].push(cb);
    });

    vi.stubGlobal('document', makeFakeDocument());
    vi.stubGlobal('window', {
      vibeyard: {
        pty: { write: mockPtyWrite, kill: vi.fn(), resize: vi.fn(), createShell: vi.fn() },
        clipboard: { write: mockVibeyardClipboardWrite },
      },
    });
    vi.stubGlobal('navigator', { clipboard: { writeText: mockClipboardWrite } });
    vi.stubGlobal('ResizeObserver', class { observe(): void {} });
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => cb());
  });

  async function setupTerminal() {
    const { appState } = await import('../state.js');
    const { initProjectTerminal, getShellTerminalInstance, getActiveShellSessionId } = await import('./project-terminal.js');

    const project = { id: 'proj1', path: '/project', terminalPanelOpen: true, terminalPanelHeight: 200, sessions: [] };
    (appState as any).activeProject = project;
    (appState as any).projects = [project];

    initProjectTerminal();

    // Trigger state-loaded → showPanel → createShell
    stateHandlers['state-loaded']?.forEach(cb => cb());

    const sessionId = getActiveShellSessionId();
    return sessionId ? getShellTerminalInstance(sessionId) : undefined;
  }

  it('copies selected text to clipboard on Ctrl+Shift+C keydown', async () => {
    const instance = await setupTerminal();
    const term = instance!.terminal as unknown as FakeTerminal;

    term.setSelection('copied text');
    term.simulateKey({ ctrlKey: true, shiftKey: true, key: 'C', type: 'keydown' });

    expect(mockVibeyardClipboardWrite).toHaveBeenCalledWith('copied text', 'explicit');
  });

  it('does not copy on keyup', async () => {
    const instance = await setupTerminal();
    const term = instance!.terminal as unknown as FakeTerminal;

    term.setSelection('some text');
    term.simulateKey({ ctrlKey: true, shiftKey: true, key: 'C', type: 'keyup' });

    expect(mockVibeyardClipboardWrite).not.toHaveBeenCalled();
  });

  it('does not copy when nothing is selected', async () => {
    const instance = await setupTerminal();
    const term = instance!.terminal as unknown as FakeTerminal;

    term.setSelection('');
    term.simulateKey({ ctrlKey: true, shiftKey: true, key: 'C', type: 'keydown' });

    expect(mockVibeyardClipboardWrite).not.toHaveBeenCalled();
  });

  it('returns false to prevent default on Ctrl+Shift+C', async () => {
    const instance = await setupTerminal();
    const term = instance!.terminal as unknown as FakeTerminal;

    const result = term.simulateKey({ ctrlKey: true, shiftKey: true, key: 'C', type: 'keydown' });

    expect(result).toBe(false);
  });
});

describe('applyThemeToAllShells()', () => {
  let stateHandlers: Record<string, (() => void)[]>;

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();

    stateHandlers = {};
    mockStateOn.mockImplementation((event: string, cb: () => void) => {
      if (!stateHandlers[event]) stateHandlers[event] = [];
      stateHandlers[event].push(cb);
    });

    vi.stubGlobal('document', makeFakeDocument());
    vi.stubGlobal('window', {
      vibeyard: {
        pty: { write: mockPtyWrite, kill: vi.fn(), resize: vi.fn(), createShell: vi.fn() },
      },
    });
    vi.stubGlobal('navigator', { clipboard: { writeText: mockClipboardWrite } });
    vi.stubGlobal('ResizeObserver', class { observe(): void {} });
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => cb());
  });

  it('updates existing shell terminals to the selected theme', async () => {
    const { darkTerminalTheme, lightTerminalTheme } = await import('../terminal-theme.js');
    const { appState } = await import('../state.js');
    const { initProjectTerminal, getShellTerminalInstance, getActiveShellSessionId, applyThemeToAllShells } = await import('./project-terminal.js');

    const project = { id: 'proj1', path: '/project', terminalPanelOpen: true, terminalPanelHeight: 200, sessions: [] };
    (appState as any).activeProject = project;
    (appState as any).projects = [project];

    initProjectTerminal();
    stateHandlers['state-loaded']?.forEach(cb => cb());

    const sessionId = getActiveShellSessionId()!;
    const instance = getShellTerminalInstance(sessionId)!;

    expect((instance.terminal as unknown as FakeTerminal).options.theme).toBe(darkTerminalTheme);

    applyThemeToAllShells('light');

    expect((instance.terminal as unknown as FakeTerminal).options.theme).toBe(lightTerminalTheme);
  });

  it('uses the current light theme for newly created shell terminals', async () => {
    const { lightTerminalTheme } = await import('../terminal-theme.js');
    const { appState } = await import('../state.js');
    const { initProjectTerminal, getShellTerminalInstance, getActiveShellSessionId } = await import('./project-terminal.js');

    const project = { id: 'proj1', path: '/project', terminalPanelOpen: true, terminalPanelHeight: 200, sessions: [] };
    (appState as any).activeProject = project;
    (appState as any).projects = [project];
    (appState as any).preferences.theme = 'light';

    initProjectTerminal();
    stateHandlers['state-loaded']?.forEach(cb => cb());

    const sessionId = getActiveShellSessionId()!;
    const instance = getShellTerminalInstance(sessionId)!;

    expect((instance.terminal as unknown as FakeTerminal).options.theme).toBe(lightTerminalTheme);
  });
});

describe('project shell location', () => {
  const createShell = vi.fn();
  let handlers: Record<string, () => void>;

  async function open(project: Record<string, unknown>) {
    vi.resetModules();
    vi.clearAllMocks();
    handlers = {};
    mockStateOn.mockImplementation((event: string, cb: () => void) => { handlers[event] = cb; });
    vi.stubGlobal('document', makeFakeDocument());
    vi.stubGlobal('window', {
      vibeyard: {
        pty: { write: mockPtyWrite, kill: vi.fn(), resize: vi.fn(), createShell },
        fs: { expandPath: vi.fn().mockResolvedValue('/home/me') },
      },
    });
    vi.stubGlobal('ResizeObserver', class { observe(): void {} });
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => cb());

    const { appState } = await import('../state.js');
    const { initProjectTerminal } = await import('./project-terminal.js');
    const record = { id: 'p', terminalPanelOpen: true, sessions: [], ...project };
    (appState as any).activeProject = record;
    (appState as any).projects = [record];
    initProjectTerminal();
    handlers['state-loaded']();
    await vi.waitFor(() => expect(createShell).toHaveBeenCalledTimes(1));
    return createShell.mock.calls[0].slice(1);
  }

  it('opens a local project in its folder', async () => {
    expect(await open({ path: '/repo' })).toEqual(['/repo', undefined]);
  });

  it('opens a remote project in its folder on the host', async () => {
    expect(await open({ path: '/srv/repo', remoteHost: 'dev' })).toEqual(['/srv/repo', 'dev']);
  });

  it("opens the Temporary project in its active session's folder only when that is local", async () => {
    const local = [{ id: 's', runPath: '/x' }];
    expect(await open({ path: '', temporary: true, sessions: local, activeSessionId: 's' })).toEqual(['/x', undefined]);
    const remote = [{ id: 's', runPath: '/srv/x', sshHost: 'dev' }];
    expect(await open({ path: '', temporary: true, sessions: remote, activeSessionId: 's' })).toEqual(['/home/me', undefined]);
  });

  it.each([['dev', 1], [undefined, 2]])('after an exit, a project change respawns only a local shell (host %s)', async (remoteHost, spawns) => {
    await open({ path: '/repo', remoteHost });
    const { handleShellPtyExit } = await import('./project-terminal.js');
    // The fake overlay has no DOM query support; only the Restart button lookup needs it.
    const query = vi.spyOn(FakeEl.prototype, 'querySelector').mockReturnValueOnce({ addEventListener: vi.fn() } as never);
    handleShellPtyExit(createShell.mock.calls[0][0], 255);
    query.mockRestore();
    handlers['project-changed']();
    await new Promise((r) => setTimeout(r));
    expect(createShell).toHaveBeenCalledTimes(spawns as number);
  });

  it('falls back to the local home when there is no folder', async () => {
    expect(await open({ path: '', temporary: true })).toEqual(['/home/me', undefined]);
  });
});
