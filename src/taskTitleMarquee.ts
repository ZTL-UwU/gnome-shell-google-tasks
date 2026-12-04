import type Gio from 'gi://Gio';

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import { TASK_TITLE_SCROLL_SPEED_KEY } from './taskTitleScrollSpeed.js';

const HOVER_DELAY_MS = 300;

const TitleLayout = GObject.registerClass(
  class GoogleTasksTitleLayout extends Clutter.BinLayout {
    overflow = 0;

    vfunc_allocate(container: Clutter.Actor, allocation: Clutter.ActorBox) {
      const label = container.get_first_child();
      if (!label)
        return;

      // Keep the label's preferred size unchanged so hovering never widens the row.
      const rtl = container.get_text_direction() === Clutter.TextDirection.RTL;
      const viewportWidth = allocation.x2 - allocation.x1;
      const [, naturalWidth] = label.get_preferred_width(-1);
      const width = Math.min(viewportWidth + this.overflow, Math.ceil(naturalWidth));
      label.allocate(new Clutter.ActorBox({
        x1: rtl ? allocation.x2 - width : allocation.x1,
        x2: rtl ? allocation.x2 : allocation.x1 + width,
        y1: allocation.y1,
        y2: allocation.y2,
      }));
    }
  },
);

export function createTaskTitleMarquee(row: St.BoxLayout, label: St.Label, settings: Gio.Settings): St.Widget {
  const layout = new TitleLayout();
  const viewport = new St.Widget({
    clip_to_allocation: true,
    layout_manager: layout,
  });
  viewport.add_child(label);

  const update = () => {
    label.remove_transition('translation-x');
    label.translation_x = 0;

    const width = viewport.width;
    const [, naturalWidth] = label.get_preferred_width(-1);
    const overflow = row.hover && viewport.mapped && St.Settings.get().enable_animations && width > 0
      ? Math.max(0, Math.ceil(naturalWidth) - width)
      : 0;

    if (layout.overflow !== overflow) {
      layout.overflow = overflow;
      layout.layout_changed();
    }

    if (overflow > 0) {
      const rtl = viewport.get_text_direction() === Clutter.TextDirection.RTL;
      const speed = settings.get_int(TASK_TITLE_SCROLL_SPEED_KEY);
      label.ease_property('translation-x', rtl ? overflow : -overflow, {
        delay: HOVER_DELAY_MS,
        duration: Math.ceil(overflow * 1000 / speed),
        mode: Clutter.AnimationMode.LINEAR,
      });
    }
  };

  row.connect('notify::hover', update);
  viewport.connect('notify::width', update);
  viewport.connect('notify::mapped', update);

  return viewport;
}
