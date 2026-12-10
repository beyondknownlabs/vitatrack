export type Nutrients = Record<string, number | null | undefined>
export interface Source { kind: string; title: string; referenceId?: string; url?: string; notes?: string }
export interface Quantity { amount: number | null; unit: string; confidence: string; massG?: number | null; volumeMl?: number | null; description?: string }
export interface Entry {
  id: string
  revision: number
  meal: string
  mealId?: string
  localTime: string | null
  name: string
  kind: string
  quantity: Quantity
  nutrients: Nutrients
  estimationMethod: string
  confidence: string
  sources: Source[]
  notes?: string
  recipeId?: string
  nutrientOverrides?: Record<string, { method: string; sourceIndex?: number; notes?: string }>
}
export interface Tombstone { id: string; revision: number; reason?: string }
export interface DayMeta {
  date: string
  revision: number
  status: 'partial' | 'complete'
  notes?: string
  reportedTotals?: Nutrients
}
export interface Day extends DayMeta { entries: Entry[]; deletedEntries: Tombstone[] }
export interface Envelope {
  format: 'vitatrack.nutrition'
  schemaVersion: '1.0.0'
  exportId: string
  exportedAt: string
  timeZone: string
  source: 'chatgpt' | 'vitatrack' | 'manual' | 'other'
  days: Day[]
}
export type Item = { id: string; date: string; revision: number } & ({ entry: Entry; deleted?: never } | { deleted: Tombstone; entry?: never })
export interface Statistic {
  type: string
  unit: string
  sum?: number
  average?: number
  minimum?: number
  maximum?: number
}
export interface Sample {
  id: string
  identity: string
  metric: string
  type: string
  source: string
  sourceVersion?: string
  device?: string
  start: number
  end: number
  originalStart: string
  originalEnd: string
  creation?: string
  originalUnit?: string
  originalValue?: string
  unit: string
  value: number | string
  syncVersion?: number
  metadata?: Record<string, string>
  workout?: { label: string; distanceKm?: number; activeKcal?: number; totalKcal?: number; statistics: Statistic[] }
  summary?: { date: string; activeKcal?: number; activeGoalKcal?: number; exerciseMinutes?: number; exerciseGoal?: number; standHours?: number; standGoal?: number }
  batch?: string
}
export interface ImportLog { id: string; kind: 'apple' | 'nutrition' | 'restore'; at: string; added: number; skipped: number; through?: number }
export interface Revisioned { id: string; revision: number }
export interface Annotation extends Revisioned {
  label?: string; notes?: string; exertion?: number; soreness?: string; fatigue?: string; weather?: string; favourite?: boolean; hidden?: boolean
}
export interface ManualWorkout extends Revisioned {
  revision: number; label: string; start: number; end: number; distanceKm?: number; activeKcal?: number; deleted?: boolean
}
export interface CheckIn extends Revisioned {
  date: string; mood?: string; stress?: number; energy?: number; soreness?: number; symptoms?: string; vaping?: string; phone?: string; deleted?: boolean
}
export interface Recipe extends Revisioned { name: string; servings: number; ingredients: Entry[]; notes?: string; deleted?: boolean }
export interface Favourite extends Revisioned { name: string; entries: Entry[]; deleted?: boolean }
export interface Goal extends Revisioned { metric: string; date: string; value: number }
export interface Audit { id: string; at: string; item: string; action: string; previous?: unknown }
export interface Settings {
  id: 'preferences'
  revision: number
  theme: 'dark' | 'light' | 'system'
  zone: string
  textSize: number
  units: 'metric' | 'imperial'
  priorities: Record<string, string[]>
  dashboard: string[]
  hidden: string[]
  zones: number[]
  pairing: number
  reminderDays: number
  hydration: 'diary' | 'apple'
  bloodPressure: boolean
  lastGenerated?: string
  lastSaved?: string
}
