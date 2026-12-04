import type Gio from 'gi://Gio';

export const TASK_CARD_PLACEMENT_KEY = 'task-card-placement';
const ABOVE_CALENDAR_KEY = 'tasks-above-calendar';
const ABOVE_WEATHER_KEY = 'tasks-above-weather';

export const TASK_CARD_PLACEMENT_KEYS = [TASK_CARD_PLACEMENT_KEY, ABOVE_CALENDAR_KEY, ABOVE_WEATHER_KEY];

export const TASK_CARD_PLACEMENTS = [
  { id: 'above-calendar', label: 'Above Calendar' },
  { id: 'below-calendar', label: 'Below Calendar' },
  { id: 'above-weather', label: 'Above Weather' },
  { id: 'below-weather', label: 'Below Weather' },
] as const;

export function getTaskCardPlacement(settings: Gio.Settings) {
  const configured = settings.get_string(TASK_CARD_PLACEMENT_KEY);
  const placement = TASK_CARD_PLACEMENTS.find(option => option.id === configured);
  if (placement)
    return placement.id;

  if (settings.get_boolean(ABOVE_CALENDAR_KEY))
    return 'above-calendar';

  return settings.get_boolean(ABOVE_WEATHER_KEY) ? 'above-weather' : 'below-weather';
}
