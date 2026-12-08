// Typed helper for the Where'd It Go? backend.
// Requests go to /api/... on the same address as the page; the Vite proxy
// forwards them to the backend, so the login cookie just works.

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

// Only present on a found item, and only for the person who reported it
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
  eventTime: string; // ISO date-time, e.g. new Date().toISOString()
  // Found items only:
  questions?: { question: string; answer: string }[]; // 2 to 5
  passThreshold?: number;
  heldLocationId?: number | null;
  heldLatitude?: number;
  heldLongitude?: number;
  heldNote?: string;
  ignoreWarnings?: boolean; // resend with true to keep flagged questions
}

export interface ApiErrorBody {
  error?: string;
  details?: string[]; // 400: list of problems to show
  overlapWarnings?: { position: number; reason: string }[]; // 422: weak questions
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
  const res = await fetch(`/api${path}`, {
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
  // First-time users get { needsProfile: true }: ask for name and role, then call
  // verifyCode again with the same code plus name and role.
  verifyCode: (email: string, code: string, name?: string, role?: UserRole) =>
    request<{ user?: User; needsProfile?: boolean }>('POST', '/auth/verify-otp', {
      email,
      code,
      name,
      role,
    }),
  logout: () => request<{ message: string }>('POST', '/auth/logout'),
  me: () => request<{ user: User }>('GET', '/me'), // throws ApiError with status 401 when signed out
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
};