import {
  doc, getDoc, setDoc, collection, getDocs, query, orderBy, where,
  getDocFromCache, getDocsFromCache, getDocFromServer, getDocsFromServer,
  DocumentReference, DocumentSnapshot, Query, QuerySnapshot,
} from 'firebase/firestore';
import { getFirebaseDb } from './firebase';
import { DailyRecord, MealEntry, UserProfile } from '@/types';
import { DEFAULT_TARGET_CALORIES, DEFAULT_TARGET_CARBS, DEFAULT_TARGET_FAT, DEFAULT_TARGET_PROTEIN } from './constants';

// ---- Fast reads -------------------------------------------------------------
// A plain getDoc/getDocs waits for the server whenever the device is online, and
// on a weak mobile connection Firestore can take ~10 s before it gives up and
// falls back to its local cache. For screens that only *display* data we instead
// return the locally cached copy immediately and refresh from the server in the
// background, handing the fresh value to `onFresh` when it arrives.
// If nothing usable is cached (first launch, new date) we wait for the server.

export type OnFresh<T> = (value: T) => void;

async function readDocFast<T>(
  ref: DocumentReference,
  convert: (snap: DocumentSnapshot) => T,
  onFresh?: OnFresh<T>,
): Promise<T> {
  if (onFresh) {
    try {
      const cached = await getDocFromCache(ref);
      if (cached.exists()) {
        getDocFromServer(ref).then(snap => onFresh(convert(snap))).catch(() => {});
        return convert(cached);
      }
    } catch {
      // not in cache
    }
  }
  return convert(await getDoc(ref));
}

async function readQueryFast<T>(
  q: Query,
  convert: (snap: QuerySnapshot) => T,
  onFresh?: OnFresh<T>,
): Promise<T> {
  if (onFresh) {
    try {
      const cached = await getDocsFromCache(q);
      if (!cached.empty) {
        getDocsFromServer(q).then(snap => onFresh(convert(snap))).catch(() => {});
        return convert(cached);
      }
    } catch {
      // cache unavailable
    }
  }
  return convert(await getDocs(q));
}

const toRecords = (snap: QuerySnapshot): DailyRecord[] => {
  const records: DailyRecord[] = [];
  snap.forEach(d => records.push(d.data() as DailyRecord));
  return records;
};

const defaultProfile: UserProfile = {
  nickname: '',
  language: 'ja',
  targetCalories: DEFAULT_TARGET_CALORIES,
  targetProtein: DEFAULT_TARGET_PROTEIN,
  targetCarbs: DEFAULT_TARGET_CARBS,
  targetFat: DEFAULT_TARGET_FAT,
};

export async function getUserProfile(uid: string, onFresh?: OnFresh<UserProfile | null>): Promise<UserProfile | null> {
  return readDocFast(
    doc(getFirebaseDb(), 'users', uid, 'data', 'profile'),
    snap => (snap.exists() ? ({ ...defaultProfile, ...snap.data() } as UserProfile) : null),
    onFresh,
  );
}

export async function saveUserProfile(uid: string, profile: Partial<UserProfile>): Promise<void> {
  // Firestore does not accept undefined values - filter them out
  const cleaned = Object.fromEntries(
    Object.entries(profile).filter(([, v]) => v !== undefined)
  );
  await setDoc(doc(getFirebaseDb(), 'users', uid, 'data', 'profile'), cleaned, { merge: true });
}

// Writes (addMeal etc.) call this without onFresh, so read-modify-write always
// starts from the server copy.
export async function getDailyRecord(uid: string, date: string, onFresh?: OnFresh<DailyRecord>): Promise<DailyRecord> {
  return readDocFast(
    doc(getFirebaseDb(), 'users', uid, 'records', date),
    snap => (snap.exists() ? (snap.data() as DailyRecord) : { date, meals: [] }),
    onFresh,
  );
}

function removeUndefined(obj: unknown): unknown {
  if (Array.isArray(obj)) return obj.map(removeUndefined);
  if (obj !== null && typeof obj === 'object') {
    return Object.fromEntries(
      Object.entries(obj as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => [k, removeUndefined(v)])
    );
  }
  return obj;
}

export async function saveDailyRecord(uid: string, record: DailyRecord): Promise<void> {
  const cleaned = removeUndefined(record) as DailyRecord;
  await setDoc(doc(getFirebaseDb(), 'users', uid, 'records', record.date), cleaned);
}

export async function addMeal(uid: string, date: string, meal: MealEntry): Promise<DailyRecord> {
  const record = await getDailyRecord(uid, date);
  record.meals.push(meal);
  await saveDailyRecord(uid, record);
  return record;
}

export async function updateMeal(uid: string, date: string, meal: MealEntry): Promise<DailyRecord> {
  const record = await getDailyRecord(uid, date);
  const idx = record.meals.findIndex(m => m.id === meal.id);
  if (idx >= 0) record.meals[idx] = meal;
  await saveDailyRecord(uid, record);
  return record;
}

export async function deleteMeal(uid: string, date: string, mealId: string): Promise<DailyRecord> {
  const record = await getDailyRecord(uid, date);
  record.meals = record.meals.filter(m => m.id !== mealId);
  await saveDailyRecord(uid, record);
  return record;
}

export async function setWeight(uid: string, date: string, weight: number): Promise<DailyRecord> {
  const record = await getDailyRecord(uid, date);
  record.weight = weight;
  await saveDailyRecord(uid, record);
  return record;
}

export async function getRecordsInRange(
  uid: string,
  startDate: string,
  endDate: string,
  onFresh?: OnFresh<DailyRecord[]>,
): Promise<DailyRecord[]> {
  const colRef = collection(getFirebaseDb(), 'users', uid, 'records');
  const q = query(
    colRef,
    where('date', '>=', startDate),
    where('date', '<=', endDate),
    orderBy('date', 'asc'),
  );
  return readQueryFast(q, toRecords, onFresh);
}

export async function getLastRecordedWeight(
  uid: string,
  beforeDate: string,
  onFresh?: OnFresh<number | undefined>,
): Promise<number | undefined> {
  const startDate = (() => {
    const [y, m, d] = beforeDate.split('-').map(Number);
    const date = new Date(y, m - 1, d - 90);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  })();
  const endDate = (() => {
    const [y, m, d] = beforeDate.split('-').map(Number);
    const date = new Date(y, m - 1, d - 1);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  })();
  const lastWeight = (records: DailyRecord[]) => {
    for (let i = records.length - 1; i >= 0; i--) {
      if (records[i].weight != null) return records[i].weight;
    }
    return undefined;
  };
  const records = await getRecordsInRange(
    uid, startDate, endDate,
    onFresh && (fresh => onFresh(lastWeight(fresh))),
  );
  return lastWeight(records);
}

export async function getAllRecords(uid: string): Promise<DailyRecord[]> {
  const colRef = collection(getFirebaseDb(), 'users', uid, 'records');
  return toRecords(await getDocs(colRef));
}
