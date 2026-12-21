'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { useTranslation } from '@/i18n/context';
import { getDailyRecord, addMeal, updateMeal, deleteMeal, setWeight, getLastRecordedWeight } from '@/lib/firestore';
import { DailyRecord, MealEntry } from '@/types';
import WeightInput from '@/components/WeightInput';
import MealForm from '@/components/MealForm';
import MealCard from '@/components/MealCard';

function toLocalDateStr(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getToday() {
  return toLocalDateStr(new Date());
}

function shiftDate(dateStr: string, delta: number) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(y, m - 1, d + delta);
  return toLocalDateStr(date);
}

function formatDateLabel(dateStr: string) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return `${date.getMonth() + 1}/${date.getDate()}（${'日月火水木金土'[date.getDay()]}）`;
}

export default function LogPage() {
  const { user } = useAuth();
  const { t } = useTranslation();
  const [selectedDate, setSelectedDate] = useState(getToday());
  const [record, setRecord] = useState<DailyRecord>({ date: selectedDate, meals: [] });
  const [editingMeal, setEditingMeal] = useState<MealEntry | null>(null);
  const [loading, setLoading] = useState(true);
  const [lastWeight, setLastWeight] = useState<number | undefined>(undefined);
  const formRef = useRef<HTMLDivElement>(null);

  const startEdit = (meal: MealEntry) => {
    setEditingMeal(meal);
    setTimeout(() => {
      formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 100);
  };

  const isToday = selectedDate === getToday();

  // Bumped on every load and every save, so a background refresh that started
  // earlier can never overwrite newer data (another date, or a meal just saved).
  const loadSeq = useRef(0);

  const loadRecord = useCallback(async () => {
    if (!user) return;
    const seq = ++loadSeq.current;
    const current = () => loadSeq.current === seq;
    setLoading(true);
    setLastWeight(undefined);

    const applyLastWeight = (w: number | undefined) => { if (current()) setLastWeight(w); };
    const applyRecord = (rec: DailyRecord) => {
      if (!current()) return;
      setRecord(rec);
      // The 90-day lookback for the previous weight no longer blocks the screen
      if (rec.weight == null) {
        getLastRecordedWeight(user.uid, selectedDate, applyLastWeight).then(applyLastWeight).catch(() => {});
      } else {
        setLastWeight(undefined);
      }
    };

    // Cached record renders immediately; the server copy updates it when it arrives
    const rec = await getDailyRecord(user.uid, selectedDate, applyRecord);
    applyRecord(rec);
    if (current()) setLoading(false);
  }, [user, selectedDate]);

  // Records returned by a write are authoritative: drop any refresh still in flight
  const applySaved = (updated: DailyRecord) => {
    loadSeq.current++;
    setRecord(updated);
  };

  useEffect(() => { loadRecord(); }, [loadRecord]);

  if (!user) return null;

  const handleSaveWeight = async (w: number) => {
    const updated = await setWeight(user.uid, selectedDate, w);
    applySaved(updated);
  };

  const handleSaveMeal = async (meal: MealEntry) => {
    if (editingMeal) {
      const updated = await updateMeal(user.uid, selectedDate, meal);
      applySaved(updated);
      setEditingMeal(null);
    } else {
      const updated = await addMeal(user.uid, selectedDate, meal);
      applySaved(updated);
    }
  };

  const handleDeleteMeal = async (mealId: string) => {
    if (!confirm(t('log.deleteConfirm'))) return;
    const updated = await deleteMeal(user.uid, selectedDate, mealId);
    applySaved(updated);
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
      </div>
    );
  }

  return (
    <div className="py-6 space-y-6">
      <h1 className="text-2xl font-bold text-gray-800">{t('log.title')}</h1>

      {/* Date Navigation */}
      <div className="flex items-center justify-between bg-white rounded-2xl shadow-sm px-4 py-3">
        <button
          onClick={() => { setEditingMeal(null); setSelectedDate(shiftDate(selectedDate, -1)); }}
          className="p-2 rounded-full hover:bg-gray-100 transition-colors text-gray-600"
        >
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5 8.25 12l7.5-7.5" /></svg>
        </button>
        <div className="text-center">
          <span className="font-semibold text-gray-800">{formatDateLabel(selectedDate)}</span>
          {isToday && <span className="ml-2 text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full">Today</span>}
        </div>
        <button
          onClick={() => { setEditingMeal(null); setSelectedDate(shiftDate(selectedDate, 1)); }}
          disabled={isToday}
          className="p-2 rounded-full hover:bg-gray-100 transition-colors text-gray-600 disabled:opacity-30 disabled:cursor-not-allowed"
        >
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="m8.25 4.5 7.5 7.5-7.5 7.5" /></svg>
        </button>
      </div>

      <WeightInput currentWeight={record.weight} lastWeight={lastWeight} onSave={handleSaveWeight} />

      <div ref={formRef}>
        {editingMeal ? (
          <MealForm
            key={`edit-${editingMeal.id}`}
            editMeal={editingMeal}
            onSave={handleSaveMeal}
            onCancel={() => setEditingMeal(null)}
          />
        ) : (
          <MealForm key="new" onSave={handleSaveMeal} />
        )}
      </div>

      {/* Today's Meals */}
      {record.meals.length > 0 && (
        <div className="space-y-2">
          <h2 className="font-semibold text-gray-800">{t('log.todayMeals')}</h2>
          {record.meals.map(meal => (
            <MealCard
              key={meal.id}
              meal={meal}
              onEdit={() => startEdit(meal)}
              onDelete={() => handleDeleteMeal(meal.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
