// Typed helper for the Where'd It Go? backend.
// Requests go to /api/... on the same address as the page; the Vite proxy
// forwards them to the backend, so the login cookie just works.
const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');

export type UserRole = 'student' | 'faculty';
export type ItemType = 'lost' | 'found';
export type ItemStatus = 'open' | 'claim_pending' | 'verified' | 'returned' | 'archived';


export interface User {
  id: string;
  name: string;
  campus_email: string;
  role: UserRole;
  is_admin: boolean;
  contact_info: string | null;
  points: number;
}

export interface CampusLocation {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  isSafeDefault: boolean;
}

export interface ItemPrivate {
  heldLocationId: number | null;
  heldLocationName: string | null;
  heldLatitude: number | null;
  heldLongitude: number | null;
  heldNote: string | null;
  questions: { position: number; question: string }[];
}

export interface Item {
  id: string;
  type: ItemType;
  category: string;
  description: string;
  locationId: number | null;
  locationName: string | null;
  placeText: string | null;
  eventTime: string;
  status: ItemStatus;
  createdAt: string;
  expiresAt: string;
  isMine: boolean;
  questionCount?: number;
  private?: ItemPrivate;
}

export interface BrowseFilters {
  type?: ItemType;
  category?: string;
  status?: ItemStatus;
  locationId?: number;
  from?: string;
  to?: string;
  q?: string;
  page?: number;
  pageSize?: number;
}

export interface ReportInput {
  type: ItemType;
  category: string;
  publicDescription: string;
  publicLocationId?: number | null;
  publicPlaceText?: string;
  eventTime: string;
  questions?: { question: string; answer: string }[];
  passThreshold?: number;
  heldLocationId?: number | null;
  heldLatitude?: number;
  heldLongitude?: number;
  heldNote?: string;
  ignoreWarnings?: boolean;
}

export interface ApiErrorBody {
  error?: string;
  details?: string[];
  overlapWarnings?: { position: number; reason: string }[];
  hint?: string;
}

export class ApiError extends Error {
  status: number;
  body: ApiErrorBody | null;

  constructor(message: string, status: number, body: ApiErrorBody | null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}/api${path}`, {
    method,
    credentials: 'include',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // no JSON body
  }

  if (!res.ok) {
    const errBody = (data as ApiErrorBody | null) ?? null;
    throw new ApiError(errBody?.error ?? `Request failed (${res.status})`, res.status, errBody);
  }
  return data as T;
}

export const auth = {
  requestCode: (email: string) => request<{ message: string }>('POST', '/auth/request-otp', { email }),
  verifyCode: (email: string, code: string, name?: string, role?: UserRole) =>
    request<{ user?: User; needsProfile?: boolean }>('POST', '/auth/verify-otp', {
      email,
      code,
      name,
      role,
    }),
  logout: () => request<{ message: string }>('POST', '/auth/logout'),
  me: () => request<{ user: User }>('GET', '/me'),
};

export const locations = {
  list: () => request<{ locations: CampusLocation[] }>('GET', '/locations'),
};

export const items = {
  categories: () => request<{ categories: string[] }>('GET', '/items/categories'),
  create: (report: ReportInput) => request<{ item: Item }>('POST', '/items', report),
  browse: (filters: BrowseFilters = {}) => {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
    });
    const qs = params.toString();
    return request<{ items: Item[]; page: number; pageSize: number; total: number }>(
      'GET',
      `/items${qs ? `?${qs}` : ''}`
    );
  },
  mine: () => request<{ items: Item[] }>('GET', '/items/mine'),
  get: (id: string) => request<{ item: Item }>('GET', `/items/${id}`),
  archive: (id: string) => request<{ status: ItemStatus }>('POST', `/items/${id}/archive`),
  updateLocation: (
    id: string,
    data: { heldLocationId?: number | null; heldLatitude?: number; heldLongitude?: number; heldNote?: string }
  ) => request<{ ok: boolean }>('PATCH', `/items/${id}/location`, data),
  foundResponse: (id: string, message: string) =>
    request<{ message: string }>('POST', `/items/${id}/found-response`, { message }),
};

export const claims = {
  get: (itemId: string) =>
    request<{
      claim: { result: 'none' | 'pending' | 'passed' | 'failed' | 'locked'; attemptsUsed: number; attemptsLeft: number; maxAttempts: number };
      itemStatus: ItemStatus;
      canAttempt: boolean;
      questions: { position: number; question: string }[];
    }>('GET', `/items/${itemId}/claim`),
  attempt: (itemId: string, answers: { position: number; answer: string }[]) =>
    request<{ result: 'passed' | 'failed' | 'locked'; attemptsLeft?: number; message: string }>(
      'POST',
      `/items/${itemId}/claim`,
      { answers }
    ),
  reveal: (itemId: string) =>
    request<{
      role: 'finder' | 'claimer';
      status?: ItemStatus;
      verifiedClaimer?: { name: string } | null;
      finder?: { name: string; contactInfo: string | null; contactMissing: boolean };
      heldLocation?: { locationId: number | null; name: string | null; latitude: number | null; longitude: number | null; note: string | null };
    }>('GET', `/items/${itemId}/reveal`),
  returnStatus: (itemId: string) =>
    request<{ return: { status: 'requested' | 'confirmed' | 'cancelled'; requestedAt: string; confirmedAt: string | null; yourRole: 'finder' | 'owner' } | null }>(
      'GET',
      `/items/${itemId}/return`
    ),
  requestReturn: (itemId: string) =>
    request<{ return: { status: string; requestedAt: string } }>('POST', `/items/${itemId}/return/request`),
  confirmReturn: (itemId: string) =>
    request<{ status: string; message: string }>('POST', `/items/${itemId}/return/confirm`),
  cancelReturn: (itemId: string) =>
    request<{ status: string }>('POST', `/items/${itemId}/return/cancel`),
};

export const me = {
  updateContact: (contactInfo: string) => request<{ user: User }>('PATCH', '/me/contact', { contactInfo }),
  claims: () =>
    request<{
      claims: {
        itemId: string;
        result: string;
        attemptsLeft: number;
        itemStatus: ItemStatus;
        category: string;
        description: string;
        updatedAt: string;
      }[];
    }>('GET', '/me/claims'),
};

export const notifications = {
  list: () =>
    request<{
      notifications: { id: string; item_id: string | null; type: string; message: string; read: boolean; created_at: string }[];
      unreadCount: number;
    }>('GET', '/notifications'),
  markRead: (id: string) => request<{ message: string }>('PATCH', `/notifications/${id}/read`),
  markAllRead: () => request<{ message: string; updatedCount: number }>('PATCH', '/notifications/read-all'),
};

export const leaderboard = {
  get: (period: 'week' | 'month' | 'all-time' = 'all-time') =>
    request<{
      period: string;
      leaderboard: { user_id: string; name: string; returns_count: string | number; rank: string | number }[];
    }>('GET', `/leaderboard?period=${period}`),
};

export const flags = {
  create: (payload: { itemId?: string; reportedUserId?: string; reason: string; details?: string }) =>
    request<{ message: string }>('POST', '/flags', payload),
  list: (status = 'open') =>
    request<{
      status: string;
      flags: {
        id: string;
        reason: string;
        details: string | null;
        status: string;
        created_at: string;
        reporter_name: string;
        item_id: string | null;
        item_description: string | null;
      }[];
    }>('GET', `/flags?status=${status}`),
  review: (id: string, status: 'under_review' | 'actioned' | 'dismissed', resolutionNote?: string) =>
    request<{ message: string }>('PATCH', `/flags/${id}`, { status, resolutionNote }),
};

