// Every kind of widget. One entry here is all it takes: the picker, the
// desktop and the panel over games go by this list. docs/SHELLS.md says how
// to add one.

import { lazy } from 'react';
import { Activity, Bot, CalendarDays, Clock as ClockIcon, CloudSun, Gauge, HardDrive, Music, StickyNote, Timer as TimerIcon } from 'lucide-react';
import { chat } from '@webde/client';
import type { Widget, WidgetSize } from '../../shell/config';
import { NowPlaying } from './media';
import type { WidgetDef } from './model';
import { Note, NoteSettings } from './notes';
import { Storage, Stream, System, SystemSettings } from './system';
import { CalendarWidget, Clock, ClockSettings, Timer, TimerSettings } from './time';
import { TIMER } from './timers';
import { Weather, WeatherSettings } from './weather';

const Assistant = lazy(() => import('../chat/Widget'));

export const WIDGETS: Record<string, WidgetDef> = {
  clock: {
    name: 'Clock', description: 'Digital, analog or world clock.', words: 'time date world zone', icon: ClockIcon, category: 'time', sizes: ['M', 'S'],
    props: { face: 'digital', seconds: false, date: true, places: [] }, sampleProps: { face: 'analog' }, View: Clock, Settings: ClockSettings,
  },
  weather: {
    name: 'Weather', description: 'Current weather and forecast.', words: 'forecast temperature rain wind', icon: CloudSun, category: 'weather', sizes: ['M', 'S', 'L'],
    props: { place: null, units: 'c', show: ['hours', 'days', 'wind', 'feels'] }, View: Weather, Settings: WeatherSettings,
  },
  system: {
    name: 'System', description: 'CPU, memory, disk and network.', words: 'monitor processor ram gpu graphics performance usage', icon: Activity, category: 'system', sizes: ['M', 'S', 'L'],
    props: { show: ['cpu', 'mem', 'disk', 'net', 'top'], every: 2 }, View: System, Settings: SystemSettings,
  },
  calendar: {
    name: 'Calendar', description: 'This month or today’s date.', words: 'date day week', icon: CalendarDays, category: 'time', sizes: ['L', 'S'], View: CalendarWidget,
  },
  media: {
    name: 'Now playing', description: 'Shows and controls what’s playing.', words: 'music video player song', icon: Music, category: 'media', sizes: ['M'], View: NowPlaying,
  },
  timer: {
    name: 'Timer', description: 'Counts down and notifies you.', words: 'countdown pomodoro focus alarm', icon: TimerIcon, category: 'time', sizes: ['M', 'S'],
    props: TIMER, sampleProps: { left: 1_122_000 }, View: Timer, Settings: TimerSettings,
  },
  storage: {
    name: 'Storage', description: 'Used and free space on each drive.', words: 'disk drive space full free', icon: HardDrive, category: 'system', sizes: ['M', 'L'], View: Storage,
  },
  note: {
    name: 'Note', description: 'Text or a checklist, in four colours.', words: 'sticky todo list write', icon: StickyNote, category: 'notes', sizes: ['M', 'S', 'L'],
    props: { text: '', list: false, color: '#f2c94c' }, sampleProps: { list: true, text: '[x] Wrap presents\n[x] Pick up the cake\nCharge the camera\nWrite cards' }, View: Note, Settings: NoteSettings,
  },
  assistant: {
    name: 'Assistant', description: 'Ask questions and see the answers.', words: 'chat ai talk bot', icon: Bot, category: 'system', sizes: ['M', 'L'],
    when: () => chat.on, View: Assistant,
  },
  stats: {
    name: 'Stream monitor', description: 'This session’s frame rate, bandwidth and latency.', words: 'fps ping figures bandwidth lag', icon: Gauge, category: 'system', sizes: ['M', 'XS'], View: Stream,
  },
};

export const SIZE_NAMES: Record<WidgetSize, string> = { XS: 'One line', S: 'Small', M: 'Medium', L: 'Large' };

/** The size a widget is shown at: its own, if its kind still has it. */
export const sizeOf = (w: Pick<Widget, 'size'>, def: WidgetDef): WidgetSize => (w.size && def.sizes.includes(w.size) ? w.size : def.sizes[0]);
