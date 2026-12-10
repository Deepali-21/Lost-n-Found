import { seedAlerts, users } from './mockData';
import { auth, items, locations, claims, me, notifications, leaderboard, flags, ApiError } from '../lib/backend';
import type { User, Item as BackendItem, CampusLocation } from '../lib/backend';

const KEY = 'where-dit-go-prototype-v1';
type Store = {
  users: any[];
  userId: string | null;
  alerts: any[];
  foundBy: Record<string, string[]>;
  flags: any[];
  theme: string;
};
const initial: Store = {
  users: users.map((u) => ({ ...u })),
  userId: null,
  alerts: seedAlerts,
  foundBy: {},
  flags: [],
  theme: 'light',
};

function getStore(): Store {
  try {
    const saved = localStorage.getItem(KEY);
    return saved ? { ...initial, ...JSON.parse(saved) } : initial;
  } catch {
    return initial;
  }
}
function save(s: Store) {
  localStorage.setItem(KEY, JSON.stringify(s));
}

// Cache real campus locations from GET /api/locations
let cachedLocations: CampusLocation[] = [];
async function ensureLocations(): Promise<CampusLocation[]> {
  if (cachedLocations.length) return cachedLocations;
  try {
    const res = await locations.list();
    cachedLocations = res.locations;
  } catch {
    // fallback if signed out
  }
  return cachedLocations;
}

// Map UI category labels <-> backend enum ('bottle' | 'id_card' | ...)
const UI_TO_BACKEND_CAT: Record<string, string> = {
  Accessories: 'other',
  Bags: 'bag',
  Books: 'books',
  Clothing: 'clothing',
  Electronics: 'electronics',
  'ID & cards': 'id_card',
  Jewelry: 'other',
  Keys: 'keys',
  Other: 'other',
  Bottle: 'bottle',
  Wallet: 'wallet',
  Stationery: 'stationery',
};

const BACKEND_TO_UI_CAT: Record<string, string> = {
  bottle: 'Bottle',
  id_card: 'ID & cards',
  electronics: 'Electronics',
  bag: 'Bags',
  keys: 'Keys',
  wallet: 'Wallet',
  clothing: 'Clothing',
  books: 'Books',
  stationery: 'Stationery',
  other: 'Other',
};

function toUiStatus(type: 'lost' | 'found', status: BackendItem['status']): string {
  if (status === 'open') return type === 'lost' ? 'Lost' : 'Found';
  if (status === 'claim_pending') return 'Claim pending';
  if (status === 'verified') return 'Verified';
  if (status === 'returned') return 'Returned';
  return 'Archived';
}

function toUiItem(b: BackendItem, currentUserId: string | null) {
  const dt = new Date(b.eventTime);
  const dateStr = Number.isNaN(dt.getTime()) ? '' : dt.toISOString().slice(0, 10);
  const timeStr = Number.isNaN(dt.getTime()) ? '' : dt.toTimeString().slice(0, 5);
  const [firstPart, ...rest] = b.description.split(': ');
  const hasSplitTitle = rest.length > 0 && firstPart.length <= 60;

  return {
    id: b.id,
    type: b.type === 'lost' ? 'Lost' : 'Found',
    category: BACKEND_TO_UI_CAT[b.category] || 'Other',
    title: hasSplitTitle ? firstPart : `${BACKEND_TO_UI_CAT[b.category] || 'Item'} report`,
    description: hasSplitTitle ? rest.join(': ') : b.description,
    place: b.locationName || b.placeText || 'Campus',
    location: b.private?.heldLocationName || b.locationName || b.placeText || 'Security Office',
    date: dateStr,
    time: timeStr,
    status: toUiStatus(b.type, b.status),
    rawStatus: b.status,
    reporterId: b.isMine && currentUserId ? currentUserId : 'other-user',
    isMine: b.isMine,
    questions: b.private?.questions?.map((q) => q.question) || [],
  };
}

function toUiUser(u: User) {
  const initials = u.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase();
  return {
    id: u.id,
    email: u.campus_email,
    name: u.name,
    role: u.role.charAt(0).toUpperCase() + u.role.slice(1),
    department: 'Campus community',
    avatar: initials || '?',
    points: u.points,
    returns: u.points,
    contact: u.contact_info ?? '',
    isAdmin: u.is_admin,
  };
}

function syncMockSession(user: ReturnType<typeof toUiUser> | null) {
  const s = getStore();
  if (!user) {
    s.userId = null;
  } else {
    if (!s.users.some((x) => x.id === user.id)) s.users.push({ ...(s.users[0] || {}), ...user });
    s.userId = user.id;
  }
  save(s);
}

// Keep question positions per item so attemptClaim sends exact { position, answer }
const questionPositions = new Map<string, number[]>();

export const api = {
  // ---- Auth ------------------------------------------------------------
  async requestCode(email: string) {
    await auth.requestCode(email);
  },
  async verifyCode(email: string, code: string, name?: string, role?: 'student' | 'faculty') {
    const res = await auth.verifyCode(email, code, name, role);
    if (res.needsProfile || !res.user) return { needsProfile: true as const };
    const user = toUiUser(res.user);
    syncMockSession(user);
    await ensureLocations();
    return { needsProfile: false as const, user };
  },
  async login(_email: string): Promise<never> {
    throw Error('login() was replaced by requestCode(email) and verifyCode(email, code).');
  },
  async getCurrentUser() {
    try {
      const { user } = await auth.me();
      const ui = toUiUser(user);
      syncMockSession(ui);
      await ensureLocations();
      return ui;
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 401)) console.warn('getCurrentUser failed', e);
      syncMockSession(null);
      return null;
    }
  },
  async logout() {
    try {
      await auth.logout();
    } catch (e) {
      console.warn('logout failed', e);
    }
    syncMockSession(null);
  },

  // ---- Locations -------------------------------------------------------
  async getLocations() {
    return ensureLocations();
  },
  get spots() {
    return cachedLocations.length
      ? cachedLocations.map((l) => l.name)
      : ['Security Office', 'Main Library Desk', 'Admin Block Office'];
  },

  // ---- Items (Browse, Detail, Create, Archive) -------------------------
    async getItems() {
    try {
      const s = getStore();
      const res = await items.browse({ pageSize: 50 });
      return res.items.map((it) => toUiItem(it, s.userId));
    } catch {
      return [];
    }
  },

  async getItem(id: string) {
    const s = getStore();
    const res = await items.get(id);
    return toUiItem(res.item, s.userId);
  },
  async createItem(data: any) {
    const s = getStore();
    const locs = await ensureLocations();
    const matchSpot = (name: string) =>
      locs.find((l) => l.name.toLowerCase() === String(name || '').toLowerCase());

    const pubLoc = matchSpot(data.place);
    const heldLoc = matchSpot(data.location) || locs[0];
    const combinedDesc = `${String(data.title || '').trim()}: ${String(data.description || '').trim()}`;
    const eventIso = new Date(`${data.date}T${data.time || '12:00'}:00`).toISOString();
    const type = String(data.type || 'Lost').toLowerCase() as 'lost' | 'found';

    const payload: any = {
      type,
      category: UI_TO_BACKEND_CAT[data.category] || 'other',
      publicDescription: combinedDesc.length >= 10 ? combinedDesc : `${combinedDesc} (campus report)`,
      publicLocationId: pubLoc ? pubLoc.id : null,
      publicPlaceText: pubLoc ? undefined : String(data.place || 'Campus'),
      eventTime: eventIso,
      ignoreWarnings: Boolean(data.ignoreWarnings),
    };

    if (type === 'found') {
      payload.heldLocationId = heldLoc ? heldLoc.id : 1;
      payload.questions = (data.questions || []).map((q: string, idx: number) => ({
        question: q,
        answer: (data.answers || [])[idx] || '',
      }));
    }

    const res = await items.create(payload);
    return toUiItem(res.item, s.userId);
  },
    async updateItem(id: string, patch: any) {
    if (patch?.status === 'Archived') {
      await items.archive(id);
    }
    if (patch?.location) {
      const locs = await ensureLocations();
      const spot = locs.find((l) => l.name.toLowerCase() === String(patch.location).toLowerCase());
      if (!spot) {
        throw new Error(`Pick one of the campus spots: ${locs.map((l) => l.name).join(', ')}`);
      }
      await items.updateLocation(id, { heldLocationId: spot.id });
    }
    return this.getItem(id);
  },


  // ---- Claims, Reveal & Handover (Member A's claims.js) ----------------
  async startClaim(id: string) {
    const res = await claims.get(id);
    questionPositions.set(
      id,
      res.questions.map((q) => q.position)
    );
    return {
      attempts: res.claim.attemptsUsed,
      locked: res.claim.result === 'locked',
      passed: res.claim.result === 'passed',
    };
  },
  async getQuestions(id: string) {
    const res = await claims.get(id);
    questionPositions.set(
      id,
      res.questions.map((q) => q.position)
    );
    return res.questions.map((q) => q.question);
  },
  async getClaimState(id: string) {
    const res = await claims.get(id);
    const passed = res.claim.result === 'passed';
    const locked = res.claim.result === 'locked';
    if (passed) {
      try {
        const rev = await claims.reveal(id);
        return {
          attempts: res.claim.attemptsUsed,
          passed: true,
          locked: false,
          contact: rev.finder?.contactInfo || `${rev.finder?.name || 'Finder'} (no contact added yet)`,
          location: rev.heldLocation?.name || rev.heldLocation?.note || 'Campus security',
        };
      } catch {
        return { attempts: res.claim.attemptsUsed, passed: true, locked: false };
      }
    }
    return { attempts: res.claim.attemptsUsed, passed: false, locked };
  },
  async attemptClaim(id: string, answers: string[]) {
    const positions = questionPositions.get(id) || answers.map((_, i) => i + 1);
    const formatted = answers.map((ans, idx) => ({
      position: positions[idx] ?? idx + 1,
      answer: ans,
    }));
    const res = await claims.attempt(id, formatted);
    if (res.result === 'passed') {
      const rev = await claims.reveal(id);
      return {
        passed: true,
        locked: false,
        attempts: 3 - (res.attemptsLeft ?? 0),
        contact: rev.finder?.contactInfo || `${rev.finder?.name || 'Finder'} (no contact added yet)`,
        location: rev.heldLocation?.name || rev.heldLocation?.note || 'Campus security',
      };
    }
    return {
      passed: false,
      locked: res.result === 'locked',
      attempts: 3 - (res.attemptsLeft ?? 0),
    };
  },
  async requestReturn(id: string) { await claims.requestReturn(id); },
  async confirmReturn(id: string) {
    await claims.confirmReturn(id);
  },
  async getClaimHistory() {
    try {
      const res = await me.claims();
      return Object.fromEntries(
        res.claims.map((c) => [c.itemId, { passed: c.result === 'passed', locked: c.result === 'locked' }])
      );
    } catch {
      return {};
    }
  },

  // ---- Profile Contact -------------------------------------------------
  async updateCurrentUser(patch: any) {
    if (patch?.contact !== undefined) {
      const res = await me.updateContact(patch.contact);
      const ui = toUiUser(res.user);
      syncMockSession(ui);
      return ui;
    }
    return null;
  },

    // ---- Member B Routes (Notifications, Leaderboard, Flags, Found Response) ----
  async getMapItems(userId: string | null) {
    if (!userId) return [];
    const all = await this.getItems();
    return all.filter((i: any) => i.isMine || i.rawStatus === 'verified');
  },
    async getUsers(period: 'week' | 'month' | 'all-time' = 'all-time') {
    try {
      const res = await leaderboard.get(period);
      return res.leaderboard.map((row) => {
        const initials = row.name
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 2)
          .map((w) => w[0])
          .join('')
          .toUpperCase();
        const count = Number(row.returns_count) || 0;
        return {
          id: row.user_id,
          name: row.name,
          avatar: initials || '?',
          points: count,
          returns: count,
        };
      });
    } catch {
      return [];
    }
  },

  async reportFound(id: string, message = 'I found an item matching your lost report. Please reach out!') {
    await items.foundResponse(id, message);
  },
  async flag(id: string, reason: string, details?: string) {
    await flags.create({ itemId: id, reason, details });
  },
  async getFlags() {
    try {
      const res = await flags.list('open');
      return res.flags.map((f) => ({
        id: f.id,
        itemId: f.item_id,
        reason: f.reason,
        details: f.details,
        reporterName: f.reporter_name,
        time: new Date(f.created_at).toLocaleString(),
      }));
    } catch {
      return [];
    }
  },
    async getAlerts() {
    try {
      const res = await notifications.list();
      return res.notifications.map((n) => ({
        id: n.id,
        itemId: n.item_id,
        type: n.type,
        message: n.message,
        read: n.read,
        time: new Date(n.created_at).toLocaleString(),
      }));
    } catch {
      return [];
    }
  },

  async markAlertsRead() {
    await notifications.markAllRead();
  },
  async getTheme() {
    return getStore().theme;
  },
  async setTheme(theme: string) {
    const s = getStore();
    s.theme = theme;
    save(s);
  },
  async createAlert(message: string) {
    const s = getStore();
    s.alerts.unshift({ id: `n-${Date.now()}`, message, time: 'Just now', read: false });
    save(s);
  },
};

