export const metrics = {
  StepCount: ['steps', 'count', 'movement'],
  DistanceWalkingRunning: ['walkDistance', 'km', 'movement'],
  DistanceCycling: ['cycleDistance', 'km', 'movement'],
  FlightsClimbed: ['flights', 'count', 'movement'],
  AppleExerciseTime: ['exercise', 'min', 'movement'],
  AppleStandTime: ['standMinutes', 'min', 'movement'],
  WalkingSpeed: ['walkingSpeed', 'km/h', 'movement'],
  WalkingStepLength: ['stepLength', 'm', 'movement'],
  ActiveEnergyBurned: ['active', 'kcal', 'energy'],
  BasalEnergyBurned: ['resting', 'kcal', 'energy'],
  HeartRate: ['heartRate', 'bpm', 'heart'],
  RestingHeartRate: ['restingHR', 'bpm', 'heart'],
  HeartRateVariabilitySDNN: ['hrv', 'ms', 'heart'],
  WalkingHeartRateAverage: ['walkingHR', 'bpm', 'heart'],
  HeartRateRecoveryOneMinute: ['hrRecovery', 'bpm', 'heart'],
  RespiratoryRate: ['respiratory', 'breaths/min', 'heart'],
  OxygenSaturation: ['oxygen', '%', 'heart'],
  VO2Max: ['vo2', 'mL/kg/min', 'heart'],
  BodyMass: ['weight', 'kg', 'body'],
  Height: ['height', 'm', 'body'],
  AppleSleepingWristTemperature: ['wristTemp', '°C', 'sleep'],
  AppleSleepingBreathingDisturbances: ['breathingDisturbances', 'count', 'sleep'],
  BloodPressureSystolic: ['systolic', 'mmHg', 'pressure'],
  BloodPressureDiastolic: ['diastolic', 'mmHg', 'pressure'],
  DietaryWater: ['water', 'mL', 'diet'],
  DietaryCaffeine: ['caffeine', 'mg', 'diet'],
  DietaryAlcohol: ['alcohol', 'g', 'diet'],
  DietaryEnergyConsumed: ['dietEnergy', 'kcal', 'diet'],
  DietaryProtein: ['dietProtein', 'g', 'diet'],
  DietaryCarbohydrates: ['dietCarbs', 'g', 'diet'],
  DietaryFatTotal: ['dietFat', 'g', 'diet'],
  DietaryFiber: ['dietFiber', 'g', 'diet'],
  DietarySugar: ['dietSugar', 'g', 'diet'],
  DietarySodium: ['dietSodium', 'mg', 'diet'],
} as const

export const cumulative = new Set([
  'steps', 'walkDistance', 'cycleDistance', 'flights', 'exercise', 'standMinutes',
  'active', 'resting', 'water', 'caffeine', 'alcohol', 'dietEnergy', 'dietProtein',
  'dietCarbs', 'dietFat', 'dietFiber', 'dietSugar', 'dietSodium',
])

export const categories = ['movement', 'energy', 'workouts', 'sleep', 'heart', 'body', 'pressure', 'diet']
export const defaultCategories = categories.filter(category => category !== 'pressure' && category !== 'diet')

const factors: Record<string, Record<string, number>> = {
  count: { count: 1 },
  km: { km: 1, m: 0.001, cm: 0.00001, mi: 1.609344, ft: 0.0003048, yd: 0.0009144 },
  m: { m: 1, km: 1000, cm: 0.01, ft: 0.3048, in: 0.0254 },
  min: { min: 1, s: 1 / 60, hr: 60, h: 60 },
  'km/h': { 'km/h': 1, 'km/hr': 1, 'm/s': 3.6, 'mi/hr': 1.609344 },
  kcal: { kcal: 1, cal: 0.001, kJ: 1 / 4.184, J: 1 / 4184 },
  bpm: { 'count/min': 1, bpm: 1, 'count/s': 60 },
  'breaths/min': { 'count/min': 1, 'breaths/min': 1, 'count/s': 60 },
  ms: { ms: 1, s: 1000 },
  '%': { '%': 1, percent: 1, fraction: 100, '1': 100 },
  'mL/kg/min': { 'mL/kg/min': 1, 'ml/kg/min': 1 },
  kg: { kg: 1, g: 0.001, lb: 0.45359237, lbs: 0.45359237 },
  mmHg: { mmHg: 1, kPa: 7.50061683 },
  mL: { mL: 1, ml: 1, L: 1000, l: 1000, 'fl_oz_us': 29.5735295625 },
  mg: { mg: 1, g: 1000, mcg: 0.001, 'µg': 0.001 },
  g: { g: 1, mg: 0.001, kg: 1000 },
  '°C': { '°C': 1, degC: 1, '°F': 5 / 9, degF: 5 / 9 },
}

export function normalize(raw: string | undefined, from: string | undefined, to: string) {
  if (!raw || !/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(raw)) return undefined
  const allowed = factors[to]
  if (!allowed || !from || !Object.hasOwn(allowed, from)) return undefined
  let value = Number(raw)
  if (to === '°C' && ['°F', 'degF'].includes(from)) value -= 32
  value *= allowed[from]
  if (!Number.isFinite(value) || Math.abs(value) > 1e12 || (value < 0 && to !== '°C') || (to === '%' && value > 100)) return undefined
  return value
}

export const sleepStages: Record<string, string> = {
  InBed: 'in-bed', Asleep: 'asleep', AsleepUnspecified: 'asleep', Awake: 'awake',
  AsleepCore: 'core', AsleepDeep: 'deep', AsleepREM: 'rem',
  0: 'in-bed', 1: 'asleep', 2: 'awake', 3: 'core', 4: 'deep', 5: 'rem',
}
