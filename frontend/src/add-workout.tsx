import * as Menu from '@radix-ui/react-dropdown-menu';
import { CalendarPlus, Plus, Sparkles, Trophy, Upload } from 'lucide-react';

/**
 * Primary add action for the whole Mini App. The menu is deliberately small:
 * working actions first, future entry points are visible but disabled.
 */
export function AddWorkoutFab({ onWorkout, onRace }: { onWorkout: () => void; onRace: () => void }) {
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger asChild>
        <button type="button" className="add-workout-fab" aria-label="Добавить тренировку">
          <Plus className="add-workout-plus" size={25} aria-hidden />
        </button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className="dropdown fab-add-menu" side="top" align="end" sideOffset={12} collisionPadding={12}>
          <Menu.Label className="fab-add-label">Добавить</Menu.Label>
          <Menu.Item className="fab-add-primary" onSelect={onWorkout}>
            <span className="fab-add-icon"><CalendarPlus size={18} aria-hidden /></span>
            <span><strong>Добавить тренировку</strong><small>Собрать план по этапам</small></span>
          </Menu.Item>
          <Menu.Item onSelect={onRace}>
            <span className="fab-add-icon"><Trophy size={17} aria-hidden /></span>
            <span><strong>Добавить соревнование</strong><small>Старт и цель в календаре</small></span>
          </Menu.Item>
          <Menu.Separator />
          <Menu.Item disabled>
            <span className="fab-add-icon"><Upload size={17} aria-hidden /></span>
            <span><strong>Импорт тренировки</strong><small>Из файла или Garmin</small></span>
            <em className="fab-add-soon">скоро</em>
          </Menu.Item>
          <Menu.Item disabled>
            <span className="fab-add-icon"><Sparkles size={17} aria-hidden /></span>
            <span><strong>Из шаблона</strong><small>Готовые планы</small></span>
            <em className="fab-add-soon">скоро</em>
          </Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
