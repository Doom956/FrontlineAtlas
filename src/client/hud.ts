// DOM HUD in the "war room" style: a calm default screen and depth one click away.
//
// Always visible (and nothing else, so the map stays readable):
//   bottom    command bar: troops (bar with the growth peak), attack share, gold (+ iron/oil/science chips once
//             they matter), build bar with category tabs (hud/commandBar.ts)
//   top-left  standings: top 5 + you, collapsible (hud/leaderboard.ts)
//   top-right cluster: drawer buttons, clock, pause / speed, sound, help, menu (hud/cluster.ts)
// Only when needed: alerts (left, under the standings: big events, a click jumps there; hud/alerts.ts), toasts (top
// centre), the advisor line or tutorial step above the command bar, the spawn bar,
// the target-mode chip, the map tooltip / build preview at the cursor, the radial menu.
// One click away: the drawers on the right (army, research, diplomacy, events, map key, the selected building,
// menu), the nation card on the left, the help page.
//
// The DOM is built once. update() runs every frame but only does cheap work there; texts and lists refresh at
// ~5 Hz through each part's update().
import { blitzHint } from './blitzUi';
import { getSettings, newPlayerPassOn, noteGameFinished, setSetting } from './settings/store';
import { NewPlayerPass } from './hud/newPlayer';
import { activeFog, fogEvent, UNMET_TOAST } from './fog/fogView';
import { reconHint } from './hud/variantOrders';
import { VARIANT_NAMES } from '../sim/variants';
import { buildingAt } from '../sim/buildings';
import { BUILDINGS, DOCTRINES, PACT_BREAK_DELAY, TICKS_PER_SECOND } from '../sim/config';
import { treatyOffersOf } from '../sim/treaty';
import { offerSentence, treatyEventText, treatyIcon } from './hud/treatyUi';
import { mods } from '../sim/rules';
import { gameSeconds } from '../sim/state';
import type { GameEvent, GameState, Player, TechId } from '../sim/types';
import type { AudioManager } from './audio';
import type { Camera } from './camera';
import { isTribe } from './compat';
import { AlertFeed, AlertWatch, alertFromEvent, isShipLossAlert, type AlertEntry, type AlertSpec } from './alerts';
import { AdvisorStrip } from './hud/advisor';
import { AlertStack, AlertsPage, MapPing } from './hud/alerts';
import { GuideController } from './guide/guide';
import { tutorialUiFacts } from './tutorial/controller';
import { Cluster } from './hud/cluster';
import { watchBarSizes } from './hud/barSizes';
import { ModChips } from './hud/modChips';
import { CommandBar, techNear } from './hud/commandBar';
import { el, setText, setVisible, type DrawerId, type HudCtx, type UnitProbe } from './hud/dom';
import { ForcesPage } from './hud/forcesPage';
import { DoctrinePage } from './hud/doctrinePage';
import { doctrineIcon, fmtDuration, levelUpText } from './doctrineView';
import { UnitCard } from './hud/unitCard';
import { OrdersBar } from './hud/ordersBar';
import {
  ArmyPage,
  BuildingPage,
  DiplomacyPage,
  Drawer,
  EventsPage,
  LegendPage,
  ResearchPage,
  SettingsPage,
} from './hud/drawers';
import { gameOverCard } from './hud/gameOver';
import { ContinueRow, VictoryChip, type ContinueRole } from './hud/gameOverContinue';
import { ChatView } from './chat/view';
import { chatEnabled, setChatEnabled, type ChatStore } from './chat/store';
import { AdminConsole } from './adminConsole';
import type { AdminConsoleDeps } from './adminConsole';
import { pruneSelection, selectionChipText, splitSelection } from './selection';
import { compactNumbers } from './render/common';
import { iconSpan, lineIcon } from './hud/glyph';
import { Leaderboard } from './hud/leaderboard';
import { NationCard } from './hud/nationCard';
import { radialSpec as buildRadialSpec } from './hud/radialSpec';
import { Toasts } from './hud/toasts';
import { MapTooltip } from './hud/tooltip';
import { button, howToPlayContent } from './menu';
import { RadialMenu } from './radial';
import type { RadialSpec } from './radial';
import { addFloater } from './uiState';
import { allyEventKind, coalitionLeader } from './allies';
import { swatchCss } from './hud/swatch';
import { foldSalvo, instruction, strikeToastText, type SalvoFold, type StrikeId } from './strikes';
import { supplyToast } from './supplyText';
import { cruiseInstruction } from './cruise';
import { stealthInstruction } from './stealth';
import { SalvoPicker } from './hud/salvoPicker';
import { AreaBar } from './hud/areaBar';
import { areaActive, areaInstruction } from './areaStrike';
import { StealthAims } from './hud/stealthAims';
import { antiRadarInstruction } from './antiRadarUi';
import type { Dispatch, UiState } from './uiState';
import { GameHistory } from './summary/history';
import { summaryView } from './summary/view';

export { techNear };

const SLOW_MS = 200; // ~5 Hz refresh of texts and lists
/** the phone layout of styles.css ("phones" section) */
const PHONE_MEDIA = '(max-width: 640px)';
/** A phone-width window (the HUD's one-panel-at-a-time layout). */
const isPhone = (): boolean => typeof matchMedia === 'function' && matchMedia(PHONE_MEDIA).matches;
/** How far right of the chat button its panel reaches (panel width and a gap), for placeChat. */
const CHAT_PANEL_REACH = 340;
/** Zoom the camera glides to when your start is placed and when the game starts (your 9x9 start ~40 px wide). */
const START_ZOOM = 4.5;
const TOAST_KINDS: Partial<Record<GameEvent['kind'], 'info' | 'good' | 'bad' | 'warn'>> = {
  underAttack: 'bad',
  surrounded: 'bad',
  capitalLost: 'bad',
  buildingLost: 'bad',
  nuke: 'bad',
  missile: 'bad',
  bombing: 'bad',
  researchDone: 'good',
  allianceFormed: 'good',
  allianceBroken: 'warn',
  allianceExpired: 'warn',
  eliminated: 'info',
  victory: 'good',
  warshipReady: 'good',
  tankDivisionReady: 'good',
  spearheadStarted: 'info',
  spearheadEnded: 'info',
  defeat: 'bad',
};

/** How the HUD runs: single player (default) or an online game. */
export interface HudOptions {
  /** online game: no pause or speed (the server's clock), an eliminated player keeps watching */
  online?: boolean;
  /** whether the Start now button shows (online: only the private lobby's host) */
  canStartNow?: () => boolean;
  /** game-over card: text of the first button (default "Play again") */
  againLabel?: string;
  /**
   * online pause: who may pause (the private lobby's host; 'guest' = a seat in a private game, 'none' = public), whether
   * the game is paused and by whom. Pausing goes through ui.paused (main sends it to the server).
   */
  pause?: () => { mode: 'host' | 'guest' | 'none'; paused: boolean; by: string };
  /** online: who may continue the finished game (gameOverContinue.ts); single player: always 'host' */
  continueRole?: () => ContinueRole;
  /** online: owner console login through the server (adminAuth) */
  adminAuth?: (code: string) => Promise<boolean>;
  /** online: the console's Games, Announce and Effects tabs (adminOnline.ts) */
  adminPowers?: AdminConsoleDeps['powers'];
  /** a tutorial game (tutorial/controller.ts): the first-game steps and the advisor's hints stay quiet */
  tutorial?: boolean;
  /** single player with autosave (save/): the Menu drawer says the game is kept */
  saves?: boolean;
  /** online: the room's chat (chat/store.ts); its button sits in the bottom-left corner */
  chat?: ChatStore;
  /** owner watching a single-player game live (watch-on-demand): always in watching mode, no player controls */
  watch?: boolean;
}

export class Hud {
  /** Set by main: leave to the menu / start a new game with the same settings. */
  onMenu: () => void = () => {};
  onPlayAgain: () => void = () => {};
  /** true while this client only watches: a spectator (humanId 0) or, online, after its nation was eliminated */
  watching = false;

  private el: HTMLElement;
  private state: GameState | null = null;
  private lastSlow = -Infinity;
  private mouse = { x: 0, y: 0 };
  private ac = new AbortController();
  private ctx: HudCtx;

  private bar: CommandBar;
  private board: Leaderboard;
  private cluster: Cluster;
  private modChips = new ModChips();
  private drawer: Drawer;
  private card: NationCard;
  private advisor: AdvisorStrip;
  /** in-game guide (guide/guide.ts): opening steps and tips; none in Tutorial mode chapters */
  private guide: GuideController | null = null;
  private toasts: Toasts;
  /** running total of the salvo being reported (bombers and rockets each write their own event) */
  private salvoFold: SalvoFold | null = null;
  private tooltip: MapTooltip;
  private unitCard: UnitCard;
  /** stance / mode bar while warships or tank divisions are selected (hud/ordersBar.ts) */
  private orders: OrdersBar;
  private probe: UnitProbe | null = null;
  private events: EventsPage;
  private building: BuildingPage;
  private radial: RadialMenu;
  /** a tutorial game: its steps say when to pick a doctrine, so the unlock toast stays quiet */
  private tutorialGame = false;
  /** new-player pass (hud/newPlayer.ts): controls appear when useful, for the first games */
  private pass: NewPlayerPass;
  /** this game's end was counted for the pass */
  private finishCounted = false;
  private ctxOpen: UiState['contextMenu'] = null;
  private tip: HTMLElement;
  private tipTarget: HTMLElement | null = null;
  private help: HTMLElement;
  private gameOver: HTMLElement;
  private gameOverShown = false;
  private continueRow: ContinueRow | null = null;
  private lastContinue = 0;
  private victoryChip = new VictoryChip();
  /** land over time, battles, key moments: the end-of-game summary's data (summary/history.ts) */
  history = new GameHistory();
  private historyFailed = false;
  /** the summary was reopened from the victory chip after a continued game (not the game-over card) */
  private reviewing = false;
  private admin: AdminConsole;
  private chat: ChatView | null = null;
  /** the chat button's lift above the command bar (px from the bottom), to skip unchanged writes */
  private chatBottom = -1;
  private chatLift = -1;
  private spawnBar: HTMLElement;
  private spawnText: HTMLElement;
  private startNowBtn: HTMLButtonElement;
  private modeChip: HTMLElement;
  /** x1 / x3 / x5 / All while a bomb or missile is aimed (hud/salvoPicker.ts) */
  private salvo!: SalvoPicker;
  /** Area mode: the marking line and the plan with Confirm / Cancel (hud/areaBar.ts) */
  private areaBar!: AreaBar;
  private stealthAims!: StealthAims;
  private modeText: HTMLElement;
  /** online: "Paused by <host>" in the middle of the screen (the host also gets Resume) */
  private pauseBanner: HTMLElement;
  private pauseText: HTMLElement;
  private resumeBtn: HTMLButtonElement;
  private seenEvents = new WeakSet<GameEvent>();
  /** last start position / phase the camera followed (followStart); "" = none yet */
  private startKey = '';
  /** the command bar block (the free map area ends above it) */
  private bottomEl: HTMLElement | null = null;
  /** the help page paused the game (and resumes it when it closes) */
  private helpPaused = false;
  private lastSelected = -1;
  private lastToast: UiState['toast'] = null;
  /** the unit selection seen last frame (phones: a new selection closes the open drawer, see updateFast) */
  private lastSel: readonly number[] = [];
  /** own bombers already announced ("Bomber on its way"); null until the first look (no toasts for old ones) */
  private seenBombers: Set<number> | null = null;
  private coalitionSeen = 0;
  /** big events (alerts.ts): the feed behind the bell, the watch for those the sim has no event for, the cards */
  private alertFeed = new AlertFeed();
  private alertWatch = new AlertWatch();
  private alertStack: AlertStack;
  private ping: MapPing;

  constructor(
    public root: HTMLElement,
    public ui: UiState,
    public dispatch: Dispatch,
    public camera: Camera,
    private audio: AudioManager | null = null,
    private hudOpts: HudOptions = {},
  ) {
    this.el = el('div', 'hud');
    this.el.classList.toggle('online', !!hudOpts.online);
    root.append(this.el);
    const self = this;
    this.ctx = {
      probe: () => self.probe,
      ui,
      dispatch,
      camera,
      state: () => self.state,
      me: () => (self.state && !self.watching ? self.state.players[self.state.humanId] ?? null : null),
      act: (a) => {
        const r = dispatch(a);
        self.refreshSoon();
        // acknowledge what has no visible result yet (the answer comes later as an event)
        if (r.ok && a.type === 'requestAlliance') {
          const to = self.state?.players[a.to];
          if (to) self.toasts.show({ text: `Alliance request sent to ${to.name}`, kind: 'info', icon: 'diplomacy', key: `sent${a.to}` });
        }
        if (r.ok && (a.type === 'offerPeace' || a.type === 'offerPact')) {
          const to = self.state?.players[a.to];
          if (to) self.toasts.show({ text: `${a.type === 'offerPeace' ? 'Peace' : 'Pact'} offer sent to ${to.name}`, kind: 'info', icon: a.type === 'offerPeace' ? 'peace' : 'pact', key: `tsent${a.to}` });
        }
        return r.ok;
      },
      confirm: (text, label, run) =>
        self.toasts.show({ text, kind: 'warn', ms: 8000, key: 'confirm', actions: [{ label, primary: true, run }, { label: 'Cancel', run: () => {} }] }),
      refreshSoon: () => self.refreshSoon(),
      openDrawer: (id, toggle) => self.openDrawer(id, toggle),
      closeDrawer: () => self.drawer.hide(),
      openNation: (id) => self.openNation(id),
      openTreaty: (id, kind) => {
        self.openNation(id);
        self.card.openPanel(kind);
      },
      focusTile: (t, z) => self.focusTile(t, z),
      toast: (text, kind) => self.toasts.show({ text, kind: kind ?? 'info' }),
      sound: (id) => {
        try {
          self.audio?.play(id);
        } catch {
          /* no audio */
        }
      },
    };

    this.board = new Leaderboard(this.ctx);
    this.card = new NationCard(this.ctx);
    this.alertStack = new AlertStack((e) => this.jumpTo(e));
    this.ping = new MapPing(camera);
    const left = el('div', 'hud-left');
    left.append(this.board.el, this.alertStack.el, this.card.el);

    this.cluster = new Cluster(this.ctx, {
      isOpen: (id) => this.drawer?.open === id,
      muted: () => getSettings().muted,
      toggleMute: () => setSetting('muted', !getSettings().muted),
      toggleHelp: () => this.toggleHelp(),
      hasAudio: () => !!this.audio,
      pauseMode: () => (hudOpts.online ? hudOpts.pause?.().mode ?? 'none' : 'local'),
      alertsUnread: () => this.alertFeed.unread,
      tutorial: () => this.tutorialGame,
    });

    this.drawer = new Drawer(this.ctx);
    this.drawer.add(new ArmyPage(this.ctx));
    this.drawer.add(new ForcesPage(this.ctx));
    this.drawer.add(new ResearchPage(this.ctx, this.ac.signal));
    this.drawer.add(new DoctrinePage(this.ctx));
    this.drawer.add(new DiplomacyPage(this.ctx));
    this.events = new EventsPage(this.ctx);
    this.drawer.add(this.events);
    this.drawer.add(new AlertsPage(this.alertFeed, (e) => this.jumpTo(e)));
    this.drawer.add(new LegendPage(this.ctx));
    this.building = new BuildingPage(this.ctx);
    this.drawer.add(this.building);
    this.advisor = new AdvisorStrip(this.ctx);
    if (hudOpts.tutorial) this.advisor.quiet();
    this.tutorialGame = !!hudOpts.tutorial;
    this.pass = new NewPlayerPass(
      {
        setDrawer: (id, shown) => this.cluster.gateDrawer(id, shown),
        setSeason: (shown) => this.cluster.gateSeason(shown),
        setBuilds: (only) => this.bar.quick.setOnly(only),
        note: (key, text) => this.toasts.show({ text, kind: 'info', icon: 'info', ms: 9000, key }),
      },
      () => !this.watching && !this.tutorialGame && newPlayerPassOn(),
    );
    if (!hudOpts.tutorial) {
      this.guide = new GuideController(this.ctx, {
        ui: () => tutorialUiFacts(this.ui, this.tutorialView()),
        strike: (id) => this.bar?.strikes.statusOf(id)?.state ?? null,
        modal: () => this.tutorialView().modal,
        strikeTipShown: (id) => this.advisor.seenStrike(id),
        canStartNow: () => hudOpts.canStartNow?.() ?? true,
      });
      // the guide's alliance and air-defence tips: the advisor does not say the same again
      const guide = this.guide;
      this.advisor.covered = (key) => guide.covers(key);
    }
    this.drawer.add(
      new SettingsPage(this.ctx, {
        advisorOn: () => this.advisor.advisorOn,
        setAdvisor: (on) => this.advisor.setAdvisor(on),
        guideOn: () => this.guide?.on ?? false,
        setGuide: (on) => this.guide?.setOn(on),
        restartGuide: () => {
          this.guide?.restart();
          this.drawer.hide();
        },
        guideOffNote: hudOpts.tutorial ? 'Off during tutorials: the tutorial card guides you.' : undefined,
        leave: () => this.onMenu(),
        saves: !!hudOpts.saves,
        chat: hudOpts.chat ? { on: () => chatEnabled(), set: (on) => setChatEnabled(on) } : undefined,
      }),
    );

    this.bar = new CommandBar(this.ctx);
    const bottom = el('div', 'hud-bottom');
    this.bottomEl = bottom;
    this.orders = new OrdersBar(this.ctx);
    bottom.append(this.orders.el, this.advisor.el, this.bar.el);
    if (this.guide) this.el.append(this.guide.bar.el);

    this.toasts = new Toasts();
    this.tooltip = new MapTooltip(this.ctx);
    this.unitCard = new UnitCard(this.ctx);
    this.tip = el('div', 'tip hidden');
    this.radial = new RadialMenu(() => {
      this.ui.contextMenu = null;
      this.refreshSoon();
    });
    this.radial.el.dataset.test = 'radial';

    // spawn bar and the target-mode chip (top centre, only when needed)
    this.spawnBar = el('div', 'spawnbar hidden');
    this.spawnBar.dataset.test = 'spawnbar';
    this.spawnText = el('span', 'sb-text');
    this.startNowBtn = button('Start now', 'wr-btn primary', () => this.ctx.act({ type: 'startNow' }));
    this.startNowBtn.dataset.test = 'start-now';
    this.spawnBar.append(el('span', 'wr-sec', 'Deployment'), this.spawnText, this.startNowBtn);
    this.modeChip = el('div', 'modechip hidden');
    this.modeChip.dataset.test = 'mode-chip';
    this.modeText = el('span', 'mc-t');
    // a labelled Cancel: the one visible way out of a target mode or a selection (Esc does the same)
    const cancel = el('button', 'mc-x mc-cancel');
    cancel.type = 'button';
    cancel.dataset.test = 'mode-cancel';
    cancel.append(iconSpan(lineIcon('close', 12, 2)), el('span', 'mc-x-l', 'Cancel'));
    cancel.addEventListener('click', () => {
      if (this.ui.mode.kind !== 'none') this.ui.mode = { kind: 'none' };
      else if (this.ui.selection.length) {
        this.ui.selection = [];
        this.ui.pendingSpearhead = null;
      } else this.ui.paused = false;
    });
    this.salvo = new SalvoPicker(this.ctx);
    this.areaBar = new AreaBar(this.ctx, !!hudOpts.online);
    this.stealthAims = new StealthAims(this.ctx);
    this.modeChip.append(this.modeText, this.salvo.el, this.stealthAims.el, cancel, this.areaBar.el);
    const top = el('div', 'hud-top');
    top.append(this.spawnBar, this.modeChip, this.toasts.el);
    // phones: the alerts stack with the top-centre messages (between the mode chip and the toasts) instead of under
    // the standings, where the full-width chip and toasts covered them and each card pushed the nation card down
    const phone = typeof matchMedia === 'function' ? matchMedia(PHONE_MEDIA) : null;
    const placeAlerts = (): void => {
      const stack = this.alertStack.el;
      if (phone?.matches) {
        if (stack.parentElement !== top) top.insertBefore(stack, this.toasts.el);
      } else if (stack.parentElement !== left) left.insertBefore(stack, this.card.el);
    };
    placeAlerts();
    phone?.addEventListener('change', placeAlerts, { signal: this.ac.signal });
    this.pauseBanner = el('div', 'pause-banner hidden');
    this.pauseBanner.dataset.test = 'pause-banner';
    this.pauseBanner.setAttribute('role', 'status');
    this.pauseText = el('span', 'pb-t');
    this.resumeBtn = button('Resume', 'wr-btn primary', () => (this.ui.paused = false));
    this.resumeBtn.dataset.test = 'resume';
    this.pauseBanner.append(iconSpan(lineIcon('pause', 18), 'pb-ic'), this.pauseText, this.resumeBtn);

    // help page and game over (modals)
    this.help = el('div', 'modal hidden');
    const hCard = el('div', 'modal-card help');
    const hHead = el('div', 'modal-head');
    const hClose = el('button', 'sq');
    hClose.type = 'button';
    hClose.setAttribute('aria-label', 'Close');
    hClose.append(iconSpan(lineIcon('close', 16)));
    hClose.addEventListener('click', () => this.setHelp(false));
    hHead.append(el('h2', '', 'How to play'), hClose);
    const hBody = el('div', 'modal-scroll');
    hBody.append(howToPlayContent());
    hCard.append(hHead, hBody);
    this.help.append(hCard);
    this.help.addEventListener('pointerdown', (e) => {
      if (e.target === this.help) this.setHelp(false);
    });
    this.gameOver = el('div', 'modal gameover hidden');

    this.el.append(this.ping.el, left, this.cluster.el, this.modChips.el, this.drawer.el, bottom, top, this.pauseBanner, this.tooltip.card, this.tooltip.odds, this.unitCard.el, this.radial.el, this.help, this.gameOver, this.tip);
    // the standings, drawers and messages are placed from the measured bar sizes (hud/barSizes.ts)
    watchBarSizes({ hud: this.el, cluster: this.cluster.el, bottom, left }, this.ac.signal);
    // after "Continue playing": the recorded winner in the top-right cluster
    this.cluster.el.append(this.victoryChip.el);
    this.victoryChip.onOpen = () => {
      const st = this.state;
      if (st) this.showSummary(st);
    };
    // the hidden owner console ("|"; adminConsole.ts)
    this.admin = new AdminConsole({
      root: this.el,
      ui,
      dispatch,
      state: () => self.state,
      online: !!hudOpts.online,
      auth: hudOpts.adminAuth,
      powers: hudOpts.adminPowers,
      toast: (text, kind) => self.toasts.show({ text, kind: kind ?? 'info' }),
    });

    // online chat (chat/view.ts): pure social, never part of the game state
    if (hudOpts.chat) {
      this.chat = new ChatView(hudOpts.chat, {
        mode: 'hud',
        cameraTile: () => {
          const s = self.state;
          if (!s || self.watching) return null;
          const x = Math.floor(camera.x);
          const y = Math.floor(camera.y);
          return x >= 0 && y >= 0 && x < s.map.width && y < s.map.height ? y * s.map.width + x : null;
        },
        showTile: (t) => self.focusTile(t, true),
        onPing: (t) => {
          const s = self.state;
          if (s && t >= 0 && t < s.map.width * s.map.height) self.ping.ping(t, s.map.width, 'warn');
        },
        onLayout: () => self.placeChat(),
      });
      this.el.append(this.chat.el);
    }

    const opts = { signal: this.ac.signal };
    // HUD size: 1 up to ~1500 px wide, then grows a little with the window (up to 1.15): readable on big screens
    // without covering more of the map
    const scaleUi = (): void => {
      const k = Math.min(window.innerWidth / 1500, window.innerHeight / 860);
      this.el.style.setProperty('--ui', Math.max(1, Math.min(1.15, k)).toFixed(3));
    };
    scaleUi();
    window.addEventListener('resize', scaleUi, opts);
    window.addEventListener(
      'pointermove',
      (e) => {
        this.mouse.x = e.clientX;
        this.mouse.y = e.clientY;
        this.tooltip.setMouse(e.clientX, e.clientY);
      },
      opts,
    );
    // Hover tips for any HUD element with data-tip.
    this.el.addEventListener('pointerover', (e) => this.onTipOver(e.target), opts);
    this.el.addEventListener('pointerleave', () => this.hideTip(), opts);
    this.el.addEventListener('pointerdown', () => this.hideTip(), opts);
    // UI sounds
    this.el.addEventListener(
      'click',
      (e) => {
        const b = (e.target as Element | null)?.closest?.('button');
        if (b && !(b as HTMLButtonElement).disabled) this.ctx.sound('uiClick');
      },
      opts,
    );
    // Clicks outside the radial menu close it (presses on the map close it in input.ts, swallowing that click).
    window.addEventListener(
      'pointerdown',
      (e) => {
        const t = e.target as Element | null;
        if (this.ui.contextMenu && !this.radial.contains(t) && !t?.closest?.('canvas.map')) this.ui.contextMenu = null;
      },
      { signal: this.ac.signal, capture: true },
    );
  }

  // ============================================================================================ public API

  /** Called every frame; texts and lists refresh at ~5 Hz. */
  update(state: GameState): void {
    const now = performance.now();
    if (this.state !== state) {
      this.state = state;
      this.lastSlow = -Infinity;
    }
    this.feedHistory(state);
    const own = state.humanId > 0 ? state.players[state.humanId] : undefined;
    // Watching: a spectator, or an online player whose nation fell while the others play on. The neutral entry
    // (id 0) stands in for "me" then: nothing is ours, every action UI is hidden.
    // a continued game (Keep watching) is watched the same way in single player
    const watching = !!this.hudOpts.watch || !own || ((!!this.hudOpts.online || !!state.continued) && !own.alive && state.phase !== 'over');
    if (watching !== this.watching) this.setWatching(watching);
    const me = own && !watching ? own : own ?? state.players[0];
    if (!me) return;
    this.drainEvents(state, me);
    this.ping.frame(now);
    if (!watching) this.followStart(state, me);
    this.updateFast(state, me);
    if (!watching) this.guide?.frame();
    this.modChips.update(state);
    this.admin.update(state);
    if (now - this.lastSlow >= SLOW_MS) {
      this.lastSlow = now;
      if (!watching) this.bar.update(state, me);
      this.board.update(state, me);
      this.cluster.update(state, me);
      this.updatePass(state, me, watching);
      if (!watching) this.card.update(state, me);
      this.drawer.update(state, me);
      this.advisor.toastUp = this.toasts.count > 0;
      if (this.guide) {
        if (watching) this.guide.bar.render(null);
        else this.guide.update(state, me, now);
        // one line at a time: the advisor waits while the guide shows something
        this.advisor.suppressed = this.guide.showing && !watching;
      }
      if (!watching) this.advisor.update(state, me, this.bar.strikes);
      if (!watching) this.announceBombers(state, me);
      if (!watching) this.announceCoalition(state, me);
      this.toasts.update();
      if (!watching) for (const a of this.alertWatch.look(state, me)) this.raiseAlert(a, state.tick);
      this.alertStack.update(now);
      if (!watching) this.tooltip.update(state, me, true);
      this.updateSpawn(state, me);
      if (this.chat) {
        this.chat.refresh();
        this.placeChat();
      }
      // units sunk or lost drop out of the selection (selection.ts)
      if (this.ui.selection.length) this.ui.selection = pruneSelection(state, state.humanId, this.ui.selection);
    }
  }

  /**
   * Marks every event the state holds now as seen (no toasts or history entries for them): an online client replaying
   * a catch-up calls it each frame, so minutes of replayed events don't flood the screen.
   */
  skipEvents(state: GameState): void {
    for (const e of state.events) this.seenEvents.add(e);
    // the alert watch takes stock again afterwards (no alerts for what the replay changed)
    this.alertWatch.reset();
  }

  /** The renderer's unit hit test: hover cards for any unit and the selected warship's card follow it. */
  setUnitProbe(p: UnitProbe): void {
    this.probe = p;
  }

  /** Extra HUD parts (the online status line) live inside the HUD so they go away with it. */
  addOverlay(node: HTMLElement): void {
    this.el.append(node);
  }

  private setWatching(on: boolean): void {
    this.watching = on;
    this.el.classList.toggle('watching', on);
    if (on) {
      this.ui.mode = { kind: 'none' };
      this.ui.contextMenu = null;
      this.ui.selectedTile = -1;
      this.card.close();
      if (this.drawer.open && this.drawer.open !== 'events' && this.drawer.open !== 'legend' && this.drawer.open !== 'settings') this.drawer.hide();
      this.radial.close();
      this.alertStack.clear();
      this.alertWatch.reset();
    }
  }

  openResearch(): void {
    this.openDrawer('research', true);
  }
  /** A strike hotkey: aim it when ready, else say in one line why not. */
  strike(id: StrikeId): void {
    if (this.watching) return;
    this.bar.strikes.aim(id);
  }
  /** A warning toast with a confirm button (input.ts: an atom bomb salvo). */
  confirm(text: string, label: string, run: () => void): void {
    this.ctx.confirm(text, label, run);
  }
  /** Opens a drawer (closing another); with toggle, a second press closes it. */
  /** One plain line as a toast (used once per game by Auto graphics quality); clicking it opens Menu, Display. */
  notice(text: string): void {
    const open = (): void => {
      this.openDrawer('settings');
      this.drawer.page<SettingsPage>('settings')?.panel.show('display');
    };
    this.toasts.show({ text, kind: 'info', icon: 'info', ms: 9000, key: 'auto-quality', onClick: open });
  }

  openDrawer(id: DrawerId, toggle = false): void {
    // a watcher has no army, forces, research, diplomacy or buildings of its own
    if (this.watching && id !== 'events' && id !== 'legend' && id !== 'settings') return;
    if (toggle && this.drawer.open === id) {
      this.drawer.hide();
      return;
    }
    // the picker answers "Choose a doctrine" and shows a choice itself: its toast would cover the picker's title
    if (id === 'doctrine') this.toasts.dismiss('doctrine');
    if (id === 'events') {
      this.cluster.setUnread(false);
    }
    this.pass.revealDrawer(id); // a hotkey or a hint opened it: its button shows from now on
    this.setHelp(false);
    // phones: a drawer and the nation card both span the width; one at a time, so neither hides the other's name
    if (isPhone()) this.card.close();
    this.drawer.show(id);
    this.refreshSoon();
  }
  toggleDrawer(id: DrawerId): void {
    this.openDrawer(id, true);
  }
  toggleHelp(): void {
    this.setHelp(this.help.classList.contains('hidden'));
  }
  /** Shows or hides the How to play page; single player pauses while it is open (and resumes if it paused it). */
  private setHelp(open: boolean): void {
    setVisible(this.help, open);
    if (this.hudOpts.online) return;
    if (open && !this.ui.paused) {
      this.ui.paused = true;
      this.helpPaused = true;
    } else if (!open && this.helpPaused) {
      this.helpPaused = false;
      this.ui.paused = false;
    }
  }
  /** Closes the topmost overlay (help, drawer, nation card); true if one was open. */
  closeOverlay(): boolean {
    if (this.admin.close()) return true;
    if (this.chat?.open) {
      this.chat.setOpen(false);
      return true;
    }
    if (!this.help.classList.contains('hidden')) {
      this.setHelp(false);
      return true;
    }
    if (this.drawer.open) {
      if (this.drawer.open === 'building') this.ui.selectedTile = -1;
      this.drawer.hide();
      return true;
    }
    if (this.card.isOpen) {
      this.card.close();
      return true;
    }
    if (this.reviewing) {
      this.closeSummary();
      return true;
    }
    return false;
  }
  // ------------------------------------------------------------------------------------------ tutorial mode

  /** What is open now, for the tutorial's step checks (tutorial/controller.ts). */
  tutorialView(): { drawer: DrawerId | null; researchTab: 'research' | 'arsenal'; buildMenu: boolean; nationCard: number; modal: boolean } {
    return {
      drawer: this.drawer.open,
      researchTab: this.drawer.page<ResearchPage>('research').currentTab,
      buildMenu: this.bar.quick.menu.open,
      nationCard: this.card.id,
      modal: !this.help.classList.contains('hidden') || !this.gameOver.classList.contains('hidden'),
    };
  }
  /** Opens a panel for a tutorial step: a drawer, the Research drawer on its Arsenal tab, or the build menu. */
  openTutorialPanel(name: DrawerId | 'build' | 'arsenal'): void {
    if (name === 'build') {
      this.drawer.hide();
      this.bar.quick.menu.show();
      return;
    }
    if (this.bar.quick.menu.open) this.bar.quick.menu.close();
    const id: DrawerId = name === 'arsenal' ? 'research' : name;
    if (this.drawer.open !== id) this.openDrawer(id);
    if (id === 'research') this.drawer.page<ResearchPage>('research').setTab(name === 'arsenal' ? 'arsenal' : 'research');
  }
  /** Tutorial mode: the quick bar starts from its defaults (no pins or most-used picks from earlier games) and saves nothing. */
  tutorialFreshQuickBar(): void {
    this.bar.quick.picks.startFresh();
  }
  /** Tutorial mode: drops the unit selection (the next map click is not "move the selected ships"). */
  tutorialClearSelection(): void {
    this.ui.selection = [];
  }
  /** Tutorial mode: closes an open drawer or the build menu. */
  tutorialClosePanels(): void {
    if (this.bar.quick.menu.open) this.bar.quick.menu.close();
    if (this.drawer.open) {
      if (this.drawer.open === 'building') this.ui.selectedTile = -1;
      this.drawer.hide();
    }
  }
  /** Centres a tile (zooms in when far out). */
  centreOn(tile: number): void {
    this.focusTile(tile, true);
  }
  /** Tutorial mode: the Research or Arsenal card that wears the Next flag (null = the usual pick). */
  tutorialNext(tech: TechId | null): void {
    this.drawer.page<ResearchPage>('research').preferNext = tech;
  }
  /** Screen point (px, relative to the HUD) of a tile's centre. */
  tilePoint(tile: number): { x: number; y: number; zoom: number } | null {
    const s = this.state;
    if (!s || tile < 0) return null;
    const w = s.map.width;
    const p = this.camera.tileToScreen((tile % w) + 0.5, ((tile / w) | 0) + 0.5);
    return { x: p.x, y: p.y, zoom: this.camera.zoom };
  }

  /** What the radial menu offers for a tile (kept public for tests). */
  radialSpec(state: GameState, me: Player, tile: number): RadialSpec {
    return buildRadialSpec(this.ctx, state, me, tile);
  }
  destroy(): void {
    this.ac.abort();
    this.admin.destroy();
    this.chat?.destroy();
    // the guide listens on window and holds the game state
    this.guide?.destroy();
    this.toasts.clear();
    this.alertStack.clear();
    this.el.remove();
    this.root.classList.remove('mm-on');
    this.state = null;
  }

  // ============================================================================================ internals

  private refreshSoon(): void {
    this.lastSlow = -Infinity;
  }

  private openNation(id: number): void {
    const s = this.state;
    const p = s?.players[id];
    if (!s || !p) return;
    // fog of war: an unmet nation has no card and no place on your map yet; a met one centres on its known capital
    const fog = activeFog(s);
    if (fog && !fog.isMet(id)) {
      this.toasts.show({ text: UNMET_TOAST, kind: 'info', key: 'unmet' });
      return;
    }
    const cap = fog ? fog.knownCapital(s, id) : p.capital;
    if (cap >= 0) this.camera.centerOn((cap % s.map.width) + 0.5, ((cap / s.map.width) | 0) + 0.5);
    if (this.watching) return;
    if (id !== s.humanId) {
      // phones: the card would open under the drawer, its name hidden above its buttons
      if (isPhone() && this.drawer.open) {
        if (this.drawer.open === 'building') this.ui.selectedTile = -1;
        this.drawer.hide();
      }
      this.card.open(id);
    } else this.card.close();
  }

  /**
   * Brings a new player to their land: when they place their start and again when the game starts, the camera glides
   * to the capital at START_ZOOM unless they are already looking at it from close up.
   */
  private followStart(state: GameState, me: Player): void {
    const key = `${me.spawned ? me.capital : -1}:${state.phase === 'spawn' ? 's' : 'p'}`;
    if (key === this.startKey) return;
    const first = this.startKey === '';
    this.startKey = key;
    if (!me.spawned || me.capital < 0 || state.phase === 'over') return;
    // a reload / rejoin into a running game: once, at the start of this view
    if (first && state.phase === 'playing' && gameSeconds(state) > 20) return;
    const w = state.map.width;
    const cx = (me.capital % w) + 0.5;
    const cy = ((me.capital / w) | 0) + 0.5;
    const cam = this.camera;
    const sp = cam.tileToScreen(cx, cy);
    const onScreen = sp.x > cam.viewW * 0.15 && sp.x < cam.viewW * 0.85 && sp.y > cam.viewH * 0.15 && sp.y < cam.viewH * 0.85;
    if (cam.zoom >= START_ZOOM && onScreen) return;
    // centre it in the map area that the HUD leaves free (the command bar and the advisor take the bottom)
    const z = Math.max(cam.zoom, START_ZOOM);
    const top = 60;
    const bottomTop = this.bottomEl?.getBoundingClientRect().top ?? cam.viewH;
    const free = bottomTop > top + 80 ? (top + bottomTop) / 2 : cam.viewH / 2;
    cam.flyTo(cx, cy + (cam.viewH / 2 - free) / z, z, 900);
  }

  /**
   * The chat button sits in the bottom-left corner; when the command bar (or the bottom column) reaches that corner
   * (narrow windows, phones) it goes just above the bar instead.
   */
  private placeChat(): void {
    const c = this.chat;
    const b = this.bottomEl;
    if (!c || !b) return;
    // the guide's root covers the whole HUD: only its bar counts
    const guideBar = this.guide?.bar.el.querySelector<HTMLElement>('.guide-bar') ?? null;
    const obstacles = [this.watching ? null : b, guideBar]
      .map((o) => (o ? o.getBoundingClientRect() : null))
      .filter((r): r is DOMRect => !!r && r.width > 0 && r.height > 0);
    const btn = c.el.getBoundingClientRect();
    const btnReach = Math.max(btn.width, 110) + 12 + 8;
    const btnH = Math.max(btn.height, 32);
    let bottom = 12;
    // bottom column first, then the guide bar (it sits above the column)
    for (const r of obstacles.sort((x, y) => y.top - x.top)) {
      if (r.left < btnReach && r.bottom > window.innerHeight - bottom - btnH - 4) bottom = Math.round(window.innerHeight - r.top + 8);
    }
    if (bottom !== this.chatBottom) {
      this.chatBottom = bottom;
      c.el.style.bottom = `${bottom}px`;
    }
    // the open panel (and the message slip) rise above the command bar and the guide bar where they would cover them
    let lift = 0;
    if (c.open || !c.el.classList.contains('hidden')) {
      const dockTop = window.innerHeight - bottom - btnH;
      const reach = 12 + CHAT_PANEL_REACH;
      for (const r of obstacles) if (r.left < reach) lift = Math.max(lift, Math.round(dockTop - r.top));
      // never past the top of the screen (the panel keeps 60 px clear for the standings' head)
      lift = Math.max(0, Math.min(lift, Math.round(dockTop - 8 - c.panelHeight() - 60)));
    }
    if (lift !== this.chatLift) {
      this.chatLift = lift;
      c.el.style.setProperty('--chat-lift', `${lift}px`);
    }
  }

  private focusTile(tile: number, zoomIn = true): void {
    const s = this.state;
    if (!s || tile < 0) return;
    const w = s.map.width;
    this.camera.centerOn((tile % w) + 0.5, ((tile / w) | 0) + 0.5);
    if (zoomIn && this.camera.zoom < START_ZOOM) this.camera.zoomAt(this.camera.viewW / 2, this.camera.viewH / 2, START_ZOOM / this.camera.zoom);
  }

  private updateSpawn(state: GameState, me: Player): void {
    const spawn = state.phase === 'spawn';
    setVisible(this.spawnBar, spawn);
    if (!spawn) return;
    const t = Math.ceil(state.spawnLeft);
    let placed = 0;
    let total = 0;
    for (const p of state.players) {
      if (!p || p.id === 0 || p.id === me.id || isTribe(p)) continue;
      total++;
      if (p.spawned) placed++;
    }
    const random = mods(state).randomSpawn;
    if (this.watching) {
      setText(this.spawnText, `Players are choosing their starts: ${placed} of ${total} nations placed, war in ${t} s.`);
      setVisible(this.startNowBtn, false);
      return;
    }
    setText(
      this.spawnText,
      me.spawned
        ? `${random ? 'Your start was picked at random.' : 'Start chosen. Click again to move it.'} ${placed} of ${total} nations placed, war in ${t} s.`
        : `Click a land tile to place your capital. ${t} s.`,
    );
    setVisible(this.startNowBtn, me.spawned && (this.hudOpts.canStartNow?.() ?? true));
  }

  private updateFast(state: GameState, me: Player): void {
    const ui = this.ui;
    // legacy toast channel (dispatch failures, input messages)
    if (ui.toast && ui.toast !== this.lastToast) {
      this.lastToast = ui.toast;
      this.toasts.show({ text: ui.toast.text, kind: ui.toast.kind ?? 'bad', key: ui.toast.key, ms: Math.max(1500, ui.toast.until - performance.now()) });
    }
    this.root.classList.toggle('mm-on', ui.showMinimap);
    // phones: selecting a warship or division (its Select button in Forces, or on the map) closes the drawer, so the
    // orders bar and the map are in view instead of two panels on the same pixels
    if (ui.selection !== this.lastSel) {
      const before = new Set(this.lastSel);
      const fresh = ui.selection.some((id) => !before.has(id));
      this.lastSel = ui.selection;
      if (fresh && this.drawer.open && this.drawer.open !== 'building' && isPhone()) {
        const c = splitSelection(state, me.id, ui.selection);
        if (c.warships.length || c.tanks.length) this.drawer.hide();
      }
    }
    // target mode chip
    let chip = '';
    if (state.phase === 'playing') {
      const m = ui.mode;
      if (m.kind === 'build') chip = `Build ${BUILDINGS[m.building].name}: click your land.`;
      else if (m.kind === 'transport') chip = 'Transport: click a coast to land on.';
      else if (m.kind === 'moveWarship') chip = 'Warship selected: click water to move it.';
      else if (m.kind === 'spawnWarship') chip = `${m.variant ? VARIANT_NAMES[m.variant] : 'Warship'}: click any water your ports reach (shaded) where it should appear.`;
      else if (m.kind === 'recon') chip = reconHint();
      else if (m.kind === 'cruise') chip = cruiseInstruction(state, m.ships);
      else if (m.kind === 'stealth') chip = stealthInstruction(state, m.aims);
      else if (m.kind === 'antiRadar') chip = antiRadarInstruction(state);
      else if (m.kind === 'buildTankDivision') chip = 'Tank division: click one of your factories.';
      else if (m.kind === 'blitz') chip = blitzHint();
      else if (m.kind === 'boxSelect') chip = 'Upgrade many: drag a box over your buildings on the map.';
      else if (m.kind === 'adminTile') chip = m.label;
      else if (m.kind === 'pillarPick') chip = m.label;
      else if (m.kind !== 'none') chip = areaActive(ui) ? areaInstruction(ui) : instruction(state, me, m, ui);
      else if (ui.selection.length && !this.watching) chip = selectionChipText(state, ui);
      else if (ui.paused && !this.hudOpts.online) chip = 'Paused';
    }
    // online pause: a calm banner for everyone
    const pz = this.hudOpts.online ? this.hudOpts.pause?.() : undefined;
    const banner = !!pz && pz.paused && state.phase !== 'over';
    setVisible(this.pauseBanner, banner);
    if (banner) {
      setText(this.pauseText, `Paused by ${pz.by}`);
      setVisible(this.resumeBtn, pz.mode === 'host');
    }
    // heartland glow on the map only while the Army drawer or the map key is open
    ui.showHeartland = !this.watching && (this.drawer.open === 'army' || this.drawer.open === 'legend');
    setText(this.modeText, chip);
    this.salvo.update(state, me);
    this.areaBar.update(state, me);
    this.stealthAims.update(state, me);
    // the wide research tree and doctrine picker cover the chip's spot at the top
    setVisible(this.modeChip, chip !== '' && this.drawer.open !== 'research' && this.drawer.open !== 'doctrine');
    this.modeChip.classList.toggle('paused', chip === 'Paused');

    this.bar.fast();
    this.cluster.fast();

    // own building selected (click on it): its drawer
    if (ui.selectedTile !== this.lastSelected) {
      this.lastSelected = ui.selectedTile;
      const b = ui.selectedTile >= 0 && ui.selectedTile < state.map.owner.length ? buildingAt(state, ui.selectedTile) : undefined;
      if (b && b.owner === me.id && !this.watching) {
        this.building.tile = ui.selectedTile;
        this.openDrawer('building');
      } else if (this.drawer.open === 'building') this.drawer.hide();
    }
    if (this.drawer.open === 'building' && !this.building.current(state, me)) {
      this.drawer.hide();
      ui.selectedTile = -1;
    }

    // radial menu open / close
    if (ui.contextMenu !== this.ctxOpen) {
      this.ctxOpen = ui.contextMenu;
      const cm = ui.contextMenu;
      const spec = cm && state.phase === 'playing' && !this.watching ? this.radialSpec(state, me, cm.tile) : null;
      if (cm && spec && (spec.centre || spec.slices.length)) this.radial.open(cm.x, cm.y, spec);
      else {
        this.radial.close();
        if (ui.contextMenu) ui.contextMenu = null;
        this.ctxOpen = null;
      }
    }

    if (!this.watching) this.tooltip.update(state, me, false);
    if (!this.watching) this.unitCard.update(state, me);
    if (!this.watching) this.orders.update(state, me);
    if (state.phase === 'over' && !this.gameOverShown) this.showGameOver(state, me);
    else if (this.gameOverShown && state.phase !== 'over' && !this.reviewing) {
      // the game was continued (continueGame): play on, the winner stays on the chip
      this.gameOverShown = false;
      this.continueRow = null;
      this.gameOver.classList.add('hidden');
    }
    this.victoryChip.update(state);
    if (this.continueRow && performance.now() - this.lastContinue > SLOW_MS) {
      this.lastContinue = performance.now();
      this.continueRow.update();
    }
  }

  /** The new-player pass (hud/newPlayer.ts): controls appear when useful; a control the guide or advisor points at appears at once. */
  private updatePass(state: GameState, me: Player, watching: boolean): void {
    if (!watching && this.guide) {
      // a control the guide or the advisor points at shows now, with its "New:" note
      for (const m of this.guide.target.matchAll(/open-(\w+)/g)) this.pass.revealDrawer(m[1], true);
      const d = this.advisor.wantsDrawer;
      if (d) this.pass.revealDrawer(d, true);
    }
    this.pass.update(state, me);
    // a finished game counts toward the pass (not a tutorial, not a spectator)
    if (state.phase === 'over' && !this.finishCounted && !watching && !this.tutorialGame && !this.hudOpts.watch) {
      this.finishCounted = true;
      noteGameFinished();
    }
  }

  // ---- events: history drawer, toasts for what matters, floaters on the map ----

  private drainEvents(state: GameState, me: Player): void {
    const evs = state.events;
    let k = evs.length - 1;
    while (k >= 0 && !this.seenEvents.has(evs[k])) k--;
    for (let i = k + 1; i < evs.length; i++) {
      const raw = evs[i];
      this.seenEvents.add(raw);
      if (raw.players.length && !raw.players.includes(me.id)) continue;
      const e = fogEvent(state, raw); // fog of war: news of nations you have not met stays vague
      const focus = this.eventFocus(state, e);
      this.events.add(state, e, focus);
      if (this.drawer.open !== 'events' && e.kind !== 'tradeDelivered' && e.kind !== 'info') {
        this.cluster.setUnread(true);
      }
      if (e.kind !== 'tradeDelivered' && e.kind !== 'info') this.pass.noteEvent();
      this.eventToast(state, me, e, focus);
      this.eventFloater(state, e);
    }
  }

  /** A big event (alerts.ts) becomes an alert card instead of a toast; true when it did (or when it stays quiet). */
  private eventAlert(state: GameState, me: Player, e: GameEvent): boolean {
    if (this.watching) return false;
    const a = alertFromEvent(state, me, e);
    if (!a) return false;
    // the opening seconds: border clashes of the first expansions are no news
    if (e.kind === 'underAttack' && gameSeconds(state) < 5) return true;
    if (isShipLossAlert(a)) this.alertWatch.noteShipEvent();
    this.raiseAlert(a, e.tick);
    return true;
  }

  private raiseAlert(a: AlertSpec, tick: number): void {
    this.pass.noteAlert();
    const { entry } = this.alertFeed.push(a, performance.now(), tick);
    this.alertStack.show(entry);
  }

  /** An alert clicked (card or log): the camera glides to its spot and a ring pings it. */
  private jumpTo(a: AlertEntry): void {
    const s = this.state;
    if (!s || a.tile < 0 || a.tile >= s.map.owner.length) return;
    const w = s.map.width;
    const cam = this.camera;
    cam.flyTo((a.tile % w) + 0.5, ((a.tile / w) | 0) + 0.5, Math.max(cam.zoom, START_ZOOM), 600);
    this.ping.ping(a.tile, w, a.tone);
  }

  private eventToast(state: GameState, me: Player, e: GameEvent, focus: number): void {
    if (this.eventAlert(state, me, e)) return;
    const go = focus >= 0 ? () => this.focusTile(focus, true) : undefined;
    if (this.doctrineToast(me, e)) return;
    if (this.treatyToast(state, me, e, go)) return;
    if (this.allyToast(state, me, e, go)) return;
    if (e.kind === 'info' && e.players[0] === me.id) {
      // our gift arrived / our alliance request was turned down: say so (other info events stay in the drawer)
      if (/ sent .+ to /.test(e.message)) {
        this.toasts.show({ text: e.message.startsWith(me.name) ? `You${e.message.slice(me.name.length)}` : e.message, kind: 'good', icon: 'gift', onClick: go });
        return;
      }
      if (/ rejected the alliance with /.test(e.message)) {
        this.toasts.show({ text: e.message, kind: 'warn', icon: 'diplomacy', onClick: go, key: `sent${e.players[1]}` });
        return;
      }
    }
    if (e.kind === 'allianceRequest') {
      const req = state.allianceRequests.find((r) => r.to === me.id && e.players.includes(r.from));
      if (req) {
        const from = req.from;
        this.toasts.show({
          text: e.message,
          kind: 'info',
          icon: 'diplomacy',
          key: `req${from}`,
          sticky: () => !!this.state?.allianceRequests.some((r) => r.from === from && r.to === me.id),
          actions: [
            { label: 'Accept', primary: true, run: () => this.ctx.act({ type: 'answerAlliance', from, accept: true }) },
            { label: 'Decline', run: () => this.ctx.act({ type: 'answerAlliance', from, accept: false }) },
          ],
          onClick: () => this.openNation(from),
        });
        return;
      }
    }
    // supply lines: our hub hit or cut, a front we cut, a convoy sunk (supplyText.ts)
    const sup = supplyToast(state, me, e);
    if (sup) {
      this.toasts.show({ text: sup.text, kind: sup.kind, icon: sup.icon, onClick: go, ms: sup.kind === 'bad' ? 6000 : 5000, key: sup.key });
      return;
    }
    // strikes: a warning when they hit us, a short report for our own (and planes shot down either way)
    const folded = foldSalvo(this.salvoFold, e, me);
    this.salvoFold = folded.fold;
    e = folded.event;
    const strike = strikeToastText(e, me);
    if (strike) {
      // one toast per strike type and other side: the report replaces the launch note instead of stacking up
      this.toasts.show({ text: strike.text, kind: strike.kind, icon: strike.icon, onClick: go, ms: strike.kind === 'bad' ? 6000 : 5000, key: `${e.kind === 'nuke' ? 'missile' : e.kind}:${e.players.find((id) => id !== me.id) ?? 0}:${strike.icon}` });
      return;
    }
    const kind = TOAST_KINDS[e.kind];
    // a few kinds only: the rest lives in the events drawer
    const show =
      kind !== undefined &&
      (e.kind !== 'eliminated' || !e.players.length || e.players[0] === me.id) &&
      (e.kind !== 'buildingLost' || e.players[0] === me.id) &&
      (e.kind !== 'capitalLost' || e.players[0] === me.id) &&
      (e.kind !== 'surrounded' || e.players[0] === me.id);
    if (e.kind === 'underAttack' && gameSeconds(state) < 5) return;
    // "<you> is under attack by X" reads better as "You are under attack by X"
    const text = compactNumbers(e.message.startsWith(`${me.name} is under attack`) ? `You are${e.message.slice(me.name.length + 3)}` : e.message);
    if (show) this.toasts.show({ text, kind, onClick: go, ms: kind === 'bad' ? 5000 : 4000, key: e.kind === 'underAttack' ? `ua${e.message}` : undefined });
  }

  /**
   * Doctrine news: unlocked (one calm toast), our own choice or switch, a new level. Another nation's choice (sent to
   * nations that border or watch it) stays in the events drawer. True when handled.
   */
  private doctrineToast(me: Player, e: GameEvent): boolean {
    if (e.kind !== 'doctrineUnlocked' && e.kind !== 'doctrineChosen' && e.kind !== 'doctrineLevelUp') return false;
    const open = () => this.openDrawer('doctrine');
    const d = me.doctrine;
    if (e.kind === 'doctrineUnlocked') {
      // the guide's doctrine tip says the same, with an arrow: no toast while it is due
      if (!d?.id && !this.tutorialGame && !this.guide?.due('doctrine')) this.toasts.show({ text: 'Choose a doctrine: Doctrine in the top bar', kind: 'info', icon: 'doctrine', ms: 7000, key: 'doctrine', onClick: open });
    } else if (e.kind === 'doctrineChosen') {
      // ours: made this tick, at our capital (the news about others carries their capital)
      if (d?.id && e.tick === d.chosenTick && e.tile === me.capital && this.drawer.open !== 'doctrine') {
        const name = DOCTRINES[d.id].name;
        const wait = (d.adaptUntilTick - e.tick) / TICKS_PER_SECOND;
        this.toasts.show({
          text: wait > 0.5 ? `Switching to ${name}: no doctrine bonus for ${fmtDuration(wait)}` : `${name} chosen. It grows stronger the longer you keep it.`,
          kind: 'good',
          icon: doctrineIcon(d.id),
          key: 'doctrine',
          onClick: open,
        });
      }
    } else if (d?.id && d.level > 1) {
      this.toasts.show({ text: levelUpText(d.id, d.level), kind: 'good', icon: doctrineIcon(d.id), ms: 5000, key: 'doctrine', onClick: open });
    }
    return true;
  }

  /**
   * Ally news (joined your war, sent troops, said no) with the ally's colour. True when handled.
   */
  /** Peace and pact news: an offer to you (with Accept and Decline until answered), and what became of treaties. True when handled. */
  private treatyToast(state: GameState, me: Player, e: GameEvent, go: (() => void) | undefined): boolean {
    const k = e.kind;
    if (k !== 'treatyOffer' && k !== 'treatyAccepted' && k !== 'treatyRefused' && k !== 'treatyOfferExpired' && k !== 'treatyEnded' && k !== 'pactBreakWarning' && k !== 'pactBroken') return false;
    if (!e.players.includes(me.id)) return true;
    const other = e.players.find((id) => id > 0 && id !== me.id) ?? 0;
    const p = other ? state.players[other] : undefined;
    const swatch = p ? swatchCss(p, me.id) : undefined;
    const onClick = go ?? (p ? () => this.openNation(other) : undefined);
    const pact = /pact/.test(e.message);
    if (k === 'treatyOffer') {
      const o = treatyOffersOf(state, me.id).find((x) => x.to === me.id && e.message.startsWith(state.players[x.from]?.name ?? '\0'));
      if (!o) return true;
      const from = o.from;
      this.toasts.show({
        text: offerSentence(state, o),
        kind: 'info',
        icon: treatyIcon(o.kind),
        swatch: swatchCss(state.players[from], me.id),
        key: `treaty${from}`,
        sticky: () => !!this.state && treatyOffersOf(this.state, me.id).some((x) => x.from === from && x.to === me.id),
        actions: [
          { label: 'Accept', primary: true, test: 'treaty-accept', run: () => this.ctx.act({ type: 'answerTreaty', from, accept: true }) },
          { label: 'Decline', test: 'treaty-decline', run: () => this.ctx.act({ type: 'answerTreaty', from, accept: false }) },
        ],
        onClick: () => this.openNation(from),
      });
      return true;
    }
    let text = compactNumbers(treatyEventText(state, me.id, e));
    let kind: 'good' | 'warn' | 'bad' | 'info' = 'info';
    if (k === 'treatyAccepted') kind = 'good';
    else if (k === 'treatyRefused' || k === 'treatyEnded' || k === 'pactBroken') kind = 'warn';
    else if (k === 'pactBreakWarning') {
      // players = [victim, breaker]: the victim is told when attacks start, the breaker that the pact is running out
      const victim = e.players[0] === me.id;
      const who = state.players[e.players[1]]?.name ?? 'They';
      text = victim ? `${who} broke your pact: they can attack in ${PACT_BREAK_DELAY} s` : `You broke the pact with ${state.players[e.players[0]]?.name ?? 'them'}: it ends in ${PACT_BREAK_DELAY} s`;
      kind = victim ? 'bad' : 'warn';
    }
    this.toasts.show({ text, kind, icon: k === 'pactBreakWarning' || k === 'pactBroken' ? 'breakAlly' : pact ? 'pact' : 'peace', swatch, ms: k === 'pactBreakWarning' ? 7000 : 5000, key: `treaty:${k}:${other}`, onClick });
    return true;
  }

  private allyToast(state: GameState, me: Player, e: GameEvent, go: (() => void) | undefined): boolean {
    const ak = allyEventKind(e);
    if (ak) {
      const other = e.players.find((id) => id > 0 && id !== me.id) ?? 0;
      const p = other ? state.players[other] : undefined;
      this.toasts.show({
        text: compactNumbers(e.message),
        kind: ak === 'allyRefused' ? 'warn' : 'good',
        icon: ak === 'allyAid' ? 'troops' : ak === 'allyJoined' ? 'attack' : 'diplomacy',
        swatch: p ? swatchCss(p, me.id) : undefined,
        ms: 5000,
        key: `ally:${ak}:${other}`,
        onClick: go ?? (p ? () => this.openNation(other) : undefined),
      });
      return true;
    }
    // a human ally asks us for help (only a note: we decide ourselves)
    const ask = e.kind === 'info' && e.players[0] === me.id ? / asks you (to attack (.+)|for troops)$/.exec(e.message) : null;
    if (ask) {
      const from = state.players.find((p) => p && p.id > 0 && e.message.startsWith(`${p.name} asks you`));
      this.toasts.show({ text: e.message, kind: 'info', icon: 'diplomacy', swatch: from ? swatchCss(from, me.id) : undefined, ms: 7000, key: `allyask:${from?.id ?? 0}`, onClick: go });
      return true;
    }
    return false;
  }

  /** The sim has no coalition event: say so when a runaway leader appears (a warning when it is you). */
  private announceCoalition(state: GameState, me: Player): void {
    const leaderId = coalitionLeader(state);
    const prev = this.coalitionSeen;
    this.coalitionSeen = leaderId;
    if (!leaderId || leaderId === prev) return;
    const leader = state.players[leaderId];
    if (!leader) return;
    const mine = leaderId === me.id;
    // fog of war: the leader is named only once you have met them
    const fog = activeFog(state);
    const known = !fog || fog.isMet(leaderId);
    const cap = fog ? fog.knownCapital(state, leaderId) : leader.capital;
    this.toasts.show({
      text: mine ? 'Nations are forming a coalition against you. Expect attacks from several sides.' : `Nations are forming a coalition against ${known ? leader.name : 'a nation you have not met'}.`,
      kind: mine ? 'bad' : 'info',
      icon: 'shield',
      swatch: known ? swatchCss(leader, me.id) : undefined,
      ms: mine ? 9000 : 5000,
      key: `coalition:${leaderId}`,
      onClick: cap >= 0 ? () => this.focusTile(cap, true) : undefined,
    });
  }

  /** A bombing run has no launch event: say that the bomber took off (the report follows when the bombs fall). */
  private announceBombers(state: GameState, me: Player): void {
    const first = this.seenBombers === null;
    const seen = (this.seenBombers ??= new Set());
    for (const u of state.units) {
      if (u.type !== 'bomber' || u.owner !== me.id || u.hp <= 0 || seen.has(u.id)) continue;
      seen.add(u.id);
      if (first || u.state !== 0) continue;
      const to = state.players[u.targetOwner]?.name ?? 'the target';
      this.toasts.show({ text: `Bomber on its way to ${to}. SAM sites and fighters can shoot it down.`, kind: 'info', icon: 'bomb', ms: 3500, key: `bombing:${u.targetOwner}:bomb` });
    }
    if (seen.size > 200) this.seenBombers = new Set(state.units.filter((u) => u.type === 'bomber' && u.owner === me.id).map((u) => u.id));
  }

  /** Map point an event is about: its tile, else the capital of a player it concerns or names, else -1. */
  private eventFocus(state: GameState, e: GameEvent): number {
    // fog of war: only spots you have explored and capitals you know (no jumping to unseen land)
    const fog = activeFog(state);
    if (e.tile >= 0) return !fog || fog.explored(e.tile) ? e.tile : -1;
    const h = state.humanId;
    const cap = (id: number) => {
      const p = state.players[id];
      if (fog) return p ? fog.knownCapital(state, id) : -1;
      return p && p.capital >= 0 ? p.capital : -1;
    };
    for (const id of e.players) if (id !== h && cap(id) >= 0) return cap(id);
    let best = -1;
    let len = 0;
    for (const p of state.players) {
      if (!p || p.id === 0 || p.name.length <= len || !e.message.includes(p.name)) continue;
      if (cap(p.id) >= 0) {
        best = cap(p.id);
        len = p.name.length;
      }
    }
    if (best >= 0) return best;
    for (const id of e.players) if (cap(id) >= 0) return cap(id);
    return -1;
  }

  /** "+gold" and "+building" texts on the map for trade deliveries and captured buildings. */
  private eventFloater(state: GameState, e: GameEvent): void {
    if (e.tile < 0) return;
    const w = state.map.width;
    const x = (e.tile % w) + 0.5;
    const y = ((e.tile / w) | 0) + 0.5;
    const born = performance.now();
    if (e.kind === 'tradeDelivered') {
      const m = /(\d[\d,.]*)\s*gold/.exec(e.message);
      addFloater(this.ui, { x, y, text: m ? `+${m[1]} gold` : '+gold', color: '#e2bf4a', born });
    } else if (e.kind === 'buildingCaptured' && e.players[0] === state.humanId) {
      const m = /captured an? (.+?) of /.exec(e.message);
      addFloater(this.ui, { x, y, text: `+${m ? m[1] : 'building'}`, color: '#b8c77a', born });
    } else if (e.kind === 'buildingDone' && e.players[0] === state.humanId && /upgraded/i.test(e.message)) {
      addFloater(this.ui, { x, y, text: e.message.replace(/.*upgraded to (level )?/i, 'Level ').replace(/\.$/, ''), color: '#e8dcb5', born });
    }
  }

  // ---- data-tip hover tips ----
  private onTipOver(target: EventTarget | null): void {
    const t = target instanceof Element ? (target.closest('[data-tip]') as HTMLElement | null) : null;
    if (t === this.tipTarget) return;
    this.tipTarget = t;
    if (!t || !t.dataset.tip) {
      this.hideTip();
      return;
    }
    this.showTip(t);
  }
  private showTip(t: HTMLElement): void {
    const lines = (t.dataset.tip ?? '').split('\n');
    this.tip.replaceChildren();
    lines.forEach((l, k) => this.tip.append(el(k === 0 && lines.length > 1 ? 'b' : 'span', k === 0 && lines.length > 1 ? 'tip-h' : 'tip-l', l)));
    setVisible(this.tip, true);
    const r = t.getBoundingClientRect();
    const w = this.tip.offsetWidth;
    const h = this.tip.offsetHeight;
    let x = r.left + r.width / 2 - w / 2;
    let y = r.top - h - 8;
    if (y < 6) y = r.bottom + 8;
    x = Math.max(6, Math.min(window.innerWidth - w - 6, x));
    this.tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }
  private hideTip(): void {
    this.tipTarget = null;
    setVisible(this.tip, false);
  }

  /** A loaded save brings the history its replay collected (main.ts continueSaved). */
  adoptHistory(history: GameHistory): void {
    this.history = history;
  }

  /** Feeds the end-of-game history (also called by the test hook's fast-forward); a failure only costs the summary. */
  feedHistory(state: GameState): void {
    if (this.historyFailed) return;
    try {
      this.history.update(state);
    } catch (err) {
      this.historyFailed = true;
      console.error('Game history error (the end summary is off for this game)', err);
    }
  }

  /** The summary block for the game-over card, or undefined (the short card) if it can't be built. */
  private summaryBlock(state: GameState): HTMLElement | undefined {
    if (this.historyFailed) return undefined;
    try {
      return summaryView(state, this.history);
    } catch (err) {
      console.error('Summary error', err);
      return undefined;
    }
  }

  /** The summary again after a continued game (victory chip): same card, "Back to the game" instead of Continue. */
  private showSummary(state: GameState): void {
    const own = state.humanId > 0 ? state.players[state.humanId] : undefined;
    const me = own ?? state.players[0];
    if (!me || state.phase === 'over') return;
    this.reviewing = true;
    this.drawer.hide();
    this.gameOver.replaceChildren(
      gameOverCard(state, me, () => this.onPlayAgain(), () => this.onMenu(), () => this.closeSummary(), this.hudOpts.againLabel, {
        summary: this.summaryBlock(state),
        lookLabel: 'Back to the game',
      }),
    );
    this.gameOver.classList.remove('hidden');
  }
  private closeSummary(): void {
    this.reviewing = false;
    this.gameOver.classList.add('hidden');
    this.gameOver.replaceChildren();
  }

  private showGameOver(state: GameState, me: Player): void {
    this.gameOverShown = true;
    this.reviewing = false;
    this.ui.contextMenu = null;
    this.ui.mode = { kind: 'none' };
    this.drawer.hide();
    this.gameOver.replaceChildren(
      gameOverCard(
        state,
        me,
        () => this.onPlayAgain(),
        () => this.onMenu(),
        () => this.gameOver.classList.add('hidden'),
        this.hudOpts.againLabel,
        { summary: this.summaryBlock(state) },
      ),
    );
    // Continue playing / Keep watching (gameOverContinue.ts) next to Play again and Main menu
    const role = this.hudOpts.continueRole ?? ((): ContinueRole => 'host');
    this.continueRow = new ContinueRow(me, role, () => this.ctx.act({ type: 'continueGame' }));
    this.gameOver.querySelector('.over-btns')?.prepend(this.continueRow.el);
    this.gameOver.classList.remove('hidden');
  }
}

