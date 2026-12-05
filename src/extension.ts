import type Gio from 'gi://Gio';
import type { GoogleTask, GoogleTaskList } from './tasksManager.js';

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { getTaskCardPlacement, TASK_CARD_PLACEMENT_KEYS } from './taskCardPlacement.js';
import { GoogleTasksManager } from './tasksManager.js';
import { createTaskTitleMarquee } from './taskTitleMarquee.js';

function titleWithoutLeadingLtrMark(title: string): string {
  const prefix = /^[\t \u200E]*\u200E/u.exec(title)?.[0];
  if (!prefix || Pango.find_base_dir(title.slice(prefix.length), -1) !== Pango.Direction.RTL)
    return title;

  // A leading left-to-right mark can override the title's first visible RTL text.
  return prefix.replaceAll('\u200E', '') + title.slice(prefix.length);
}

function taskTitleForDisplay(title: string): string {
  const text = titleWithoutLeadingLtrMark(title);
  const phrases = text.split(',,');
  if (phrases.length !== 2)
    return text;

  const [first, second] = phrases;
  if (Pango.find_base_dir(first, -1) !== Pango.Direction.RTL
    || Pango.find_base_dir(second, -1) !== Pango.Direction.RTL) {
    return text;
  }

  const hasLtrText = (phrase: string) =>
    [...phrase].some(character => Pango.find_base_dir(character, -1) === Pango.Direction.LTR);

  // Put the RTL-only phrase first without moving English words inside the mixed phrase.
  if (hasLtrText(first) && !hasLtrText(second))
    return `${second.trim()}،، ${first.trim()}`;

  return text;
}

const EditTaskDialog = GObject.registerClass({
  GTypeName: 'GoogleTasksEditTaskDialog',
  Signals: {
    'task-updated': { param_types: [GObject.TYPE_STRING, GObject.TYPE_STRING] },
    'task-delete-confirmed': {},
  },
}, class EditTaskDialog extends ModalDialog.ModalDialog {
  private _entry!: St.Entry;
  private _descriptionEntry!: St.Entry;
  private _deleteWarning!: St.Label;
  private _originalTitle = '';

  _init() {
    super._init({
      styleClass: 'google-tasks-add-dialog',
      destroyOnClose: true,
    });

    const titleLabel = new St.Label({
      text: 'Edit Task',
      style_class: 'google-tasks-dialog-title',
    });
    this.contentLayout.add_child(titleLabel);

    this._entry = new St.Entry({
      style_class: 'google-tasks-dialog-entry',
      hint_text: 'Task title',
      can_focus: true,
      x_expand: true,
    });
    this.contentLayout.add_child(this._entry);

    this._descriptionEntry = new St.Entry({
      style_class: 'google-tasks-dialog-entry',
      hint_text: 'Description',
      can_focus: true,
      x_expand: true,
    });
    this.contentLayout.add_child(this._descriptionEntry);

    this._deleteWarning = new St.Label({
      text: 'Delete this task permanently? If it was assigned from another app, this can also delete the original task there.',
      visible: false,
    });
    this._deleteWarning.clutter_text.set_line_wrap(true);
    this.contentLayout.add_child(this._deleteWarning);

    this._showEditButtons();
    this.setInitialKeyFocus(this._entry);
  }

  private _showEditButtons() {
    this.setButtons([
      {
        label: 'Cancel',
        action: () => this.close(),
        key: Clutter.KEY_Escape,
      },
      {
        label: 'Delete…',
        action: () => this._confirmDelete(),
      },
      {
        label: 'Save',
        default: true,
        action: () => this._onSave(),
      },
    ]);
  }

  private _confirmDelete() {
    this._entry.hide();
    this._descriptionEntry.hide();
    this._deleteWarning.show();
    this.clearButtons();
    const cancel = this.addButton({
      label: 'Cancel',
      key: Clutter.KEY_Escape,
      action: () => {
        this._deleteWarning.hide();
        this._entry.show();
        this._descriptionEntry.show();
        this._showEditButtons();
        this._entry.grab_key_focus();
      },
    });
    this.addButton({
      label: 'Delete',
      action: () => {
        this.emit('task-delete-confirmed');
        this.close();
      },
    }).add_style_class_name('destructive-action');
    cancel.grab_key_focus();
  }

  setTask(title: string, notes: string) {
    this._originalTitle = title;
    this._entry.set_text(taskTitleForDisplay(title));
    this._descriptionEntry.set_text(notes);
  }

  _onSave() {
    const title = this._entry.get_text().trim();
    if (title.length > 0) {
      const description = this._descriptionEntry.get_text().trim();
      const savedTitle = title === taskTitleForDisplay(this._originalTitle).trim() ? this._originalTitle : title;
      this.emit('task-updated', savedTitle, description);
    }
    this.close();
  }
});

const AddTaskDialog = GObject.registerClass({
  GTypeName: 'GoogleTasksAddTaskDialog',
  Signals: {
    'task-created': { param_types: [GObject.TYPE_STRING, GObject.TYPE_STRING] },
  },
}, class AddTaskDialog extends ModalDialog.ModalDialog {
  private _titleLabel!: St.Label;
  private _entry!: St.Entry;
  private _descriptionEntry!: St.Entry;

  _init() {
    super._init({
      styleClass: 'google-tasks-add-dialog',
      destroyOnClose: true,
    });

    this._titleLabel = new St.Label({
      text: 'New Task',
      style_class: 'google-tasks-dialog-title',
    });
    this.contentLayout.add_child(this._titleLabel);

    this._entry = new St.Entry({
      style_class: 'google-tasks-dialog-entry',
      hint_text: 'Task title',
      can_focus: true,
      x_expand: true,
    });
    this.contentLayout.add_child(this._entry);

    this._descriptionEntry = new St.Entry({
      style_class: 'google-tasks-dialog-entry',
      hint_text: 'Description (optional)',
      can_focus: true,
      x_expand: true,
    });
    this.contentLayout.add_child(this._descriptionEntry);

    this.setButtons([
      {
        label: 'Cancel',
        action: () => this.close(),
        key: Clutter.KEY_Escape,
      },
      {
        label: 'Save',
        default: true,
        action: () => this._onAdd(),
      },
    ]);

    this.setInitialKeyFocus(this._entry);
  }

  setDialogTitle(title: string) {
    this._titleLabel.set_text(title);
  }

  _onAdd() {
    const title = this._entry.get_text().trim();
    if (title.length > 0) {
      const description = this._descriptionEntry.get_text().trim();
      this.emit('task-created', title, description);
    }
    this.close();
  }
});

const TasksSection = GObject.registerClass({
  GTypeName: 'GoogleTasksSection',
  Signals: {
    'add-task-clicked': {},
  },
}, class TasksSection extends St.Button {
  private _taskListDropdownButton!: St.Button;
  private _taskListDropdownLabel!: St.Label;
  private _taskListDropdownMenu!: PopupMenu.PopupMenu;
  private _taskListDropdownMenuManager!: PopupMenu.PopupMenuManager;
  private _activeTasksList!: St.BoxLayout;
  private _completedHeaderButton!: St.Button;
  private _completedChevronIcon!: St.Icon;
  private _completedTasksList!: St.BoxLayout;
  private _completedExpanded: boolean = false;
  private readonly _settings: Gio.Settings;

  constructor(settings: Gio.Settings) {
    super({
      style_class: 'weather-button',
      x_expand: true,
      can_focus: false,
      layout_manager: new Clutter.BoxLayout({ orientation: Clutter.Orientation.VERTICAL }),
    });
    this._settings = settings;

    const box = new St.BoxLayout({
      style_class: 'weather-box',
      orientation: Clutter.Orientation.VERTICAL,
      x_expand: true,
    });
    this.add_child(box);

    const titleBox = new St.BoxLayout({ style_class: 'weather-header-box' });

    this._taskListDropdownLabel = new St.Label({
      text: 'Task Lists',
      y_align: Clutter.ActorAlign.CENTER,
      x_expand: true,
    });
    this._taskListDropdownLabel.clutter_text.set_ellipsize(3); // Pango.EllipsizeMode.END

    const dropdownIcon = new St.Icon({
      icon_name: 'pan-down-symbolic',
      icon_size: 12,
    });

    const dropdownContent = new St.BoxLayout({
      x_expand: true,
      y_align: Clutter.ActorAlign.CENTER,
    });
    dropdownContent.add_child(this._taskListDropdownLabel);
    dropdownContent.add_child(dropdownIcon);

    this._taskListDropdownButton = new St.Button({
      style_class: 'google-tasks-dropdown-button',
      can_focus: true,
      x_expand: true,
      child: dropdownContent,
    });

    this._taskListDropdownMenu = new PopupMenu.PopupMenu(this._taskListDropdownButton, 0.5, St.Side.TOP);
    Main.uiGroup.add_child(this._taskListDropdownMenu.actor);
    this._taskListDropdownMenu.actor.hide();

    this._taskListDropdownMenuManager = new PopupMenu.PopupMenuManager(this);
    this._taskListDropdownMenuManager.addMenu(this._taskListDropdownMenu);

    this._taskListDropdownButton.connect('clicked', () => {
      this._taskListDropdownMenu.toggle();
      return Clutter.EVENT_STOP;
    });

    const addButton = new St.Button({
      style_class: 'google-tasks-add-button',
      can_focus: true,
      y_align: Clutter.ActorAlign.CENTER,
      child: new St.Icon({
        icon_name: 'list-add-symbolic',
        icon_size: 15,
      }),
    });
    addButton.connect('clicked', () => {
      this.emit('add-task-clicked');
      return Clutter.EVENT_STOP;
    });

    titleBox.add_child(this._taskListDropdownButton);
    titleBox.add_child(addButton);
    box.add_child(titleBox);

    const taskBody = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL });
    const taskScroll = new St.ScrollView({
      style_class: 'google-tasks-list-scroll',
      x_expand: true,
      hscrollbar_policy: St.PolicyType.NEVER,
      vscrollbar_policy: St.PolicyType.AUTOMATIC,
      child: taskBody,
    });
    box.add_child(taskScroll);

    this._activeTasksList = new St.BoxLayout({
      style_class: 'tasks-list',
      orientation: Clutter.Orientation.VERTICAL,
      x_expand: true,
    });

    taskBody.add_child(this._activeTasksList);

    const completedHeaderContent = new St.BoxLayout({
      x_expand: true,
      y_align: Clutter.ActorAlign.CENTER,
    });
    const completedLabel = new St.Label({
      text: 'Completed',
      y_align: Clutter.ActorAlign.CENTER,
      x_expand: true,
      style_class: 'tasks-completed-label',
    });
    this._completedChevronIcon = new St.Icon({
      icon_name: 'pan-end-symbolic',
      icon_size: 12,
      style_class: 'tasks-completed-chevron',
    });
    completedHeaderContent.add_child(completedLabel);
    completedHeaderContent.add_child(this._completedChevronIcon);

    this._completedHeaderButton = new St.Button({
      style_class: 'tasks-completed-toggle',
      can_focus: true,
      x_expand: true,
      child: completedHeaderContent,
      visible: false,
    });
    this._completedHeaderButton.connect('clicked', () => {
      this._setCompletedExpanded(!this._completedExpanded);
      return Clutter.EVENT_STOP;
    });

    this._completedTasksList = new St.BoxLayout({
      style_class: 'tasks-list tasks-completed-list',
      orientation: Clutter.Orientation.VERTICAL,
      x_expand: true,
      visible: false,
    });

    taskBody.add_child(this._completedHeaderButton);
    taskBody.add_child(this._completedTasksList);

    this.connect('destroy', () => {
      this._taskListDropdownMenu.destroy();
    });
  }

  setTaskLists(taskLists: GoogleTaskList[], selectedTaskListId: string, onSelect: (taskListId: string) => void) {
    this._taskListDropdownMenu.removeAll();

    if (taskLists.length === 0) {
      this._taskListDropdownLabel.set_text('No task lists');
      this._taskListDropdownButton.reactive = false;
      this._taskListDropdownMenu.close();
      return;
    }

    this._taskListDropdownButton.reactive = true;
    const selectedTaskList = taskLists.find(list => list.id === selectedTaskListId) ?? taskLists[0];
    this._taskListDropdownLabel.set_text(selectedTaskList.title);

    for (const list of taskLists) {
      const dropdownItem = new PopupMenu.PopupMenuItem(list.title);
      if (list.id === selectedTaskListId)
        dropdownItem.setOrnament(PopupMenu.Ornament.CHECK);

      dropdownItem.connect('activate', () => {
        onSelect(list.id);
      });

      this._taskListDropdownMenu.addMenuItem(dropdownItem);
    }
  }

  private _addTaskRow(
    task: GoogleTask,
    isCompleted: boolean,
    onComplete?: (task: GoogleTask) => void,
    onUncomplete?: (task: GoogleTask) => void,
    onEdit?: (task: GoogleTask) => void,
    onAddSubtask?: (task: GoogleTask) => void,
    depth: number = 0,
  ) {
    const displayTitle = taskTitleForDisplay(task.title);
    const box = new St.BoxLayout({
      style_class: depth > 0 ? 'task-box task-box-subtask' : 'task-box',
      orientation: Clutter.Orientation.HORIZONTAL,
      y_align: Clutter.ActorAlign.CENTER,
      reactive: true,
      track_hover: true,
    });
    const radio = new St.Button({
      style_class: 'task-radio',
      can_focus: true,
      y_align: Clutter.ActorAlign.CENTER,
    });

    const checkIcon = new St.Icon({
      icon_name: 'object-select-symbolic',
      style_class: 'task-radio-check',
      icon_size: 15,
    });
    checkIcon.opacity = isCompleted ? 255 : 0;
    radio.set_child(checkIcon);

    radio.connect('notify::hover', () => {
      if (!isCompleted && !radio.has_style_class_name('task-radio-completed'))
        checkIcon.opacity = radio.hover ? 255 : 0;
    });

    const label = new St.Label({
      text: displayTitle,
      style_class: 'task-label',
      x_align: Clutter.ActorAlign.START,
      y_align: Clutter.ActorAlign.CENTER,
    });

    const textBox = new St.BoxLayout({
      orientation: Clutter.Orientation.VERTICAL,
      y_align: Clutter.ActorAlign.CENTER,
      x_expand: true,
    });
    textBox.add_child(createTaskTitleMarquee(box, label, this._settings));

    if (task.notes) {
      const descLabel = new St.Label({
        text: task.notes,
        style_class: 'task-description',
        x_align: Clutter.ActorAlign.START,
        y_align: Clutter.ActorAlign.CENTER,
      });
      descLabel.clutter_text.set_line_wrap(true);
      descLabel.clutter_text.set_ellipsize(3); // Pango.EllipsizeMode.END
      descLabel.clutter_text.set_single_line_mode(false);
      textBox.add_child(descLabel);
    }

    if (isCompleted) {
      radio.add_style_class_name('task-radio-completed');
      label.add_style_class_name('task-label-completed');
      radio.connect('clicked', () => {
        radio.reactive = false;
        if (onUncomplete)
          onUncomplete(task);
      });
    }
    else {
      radio.connect('clicked', () => {
        radio.add_style_class_name('task-radio-completed');
        checkIcon.opacity = 255;
        label.add_style_class_name('task-label-completed');
        radio.reactive = false;
        if (onComplete)
          onComplete(task);
      });
    }

    const addSubtaskButton = new St.Button({
      style_class: 'task-subtask-button',
      can_focus: true,
      y_align: Clutter.ActorAlign.CENTER,
      child: new St.Icon({
        icon_name: 'list-add-symbolic',
        icon_size: 12,
      }),
    });
    addSubtaskButton.opacity = 0;

    if (!isCompleted && onAddSubtask) {
      addSubtaskButton.connect('clicked', () => {
        onAddSubtask(task);
        return Clutter.EVENT_STOP;
      });

      box.connect('notify::hover', () => {
        addSubtaskButton.opacity = box.hover ? 255 : 0;
      });
    }

    const editButton = new St.Button({
      style_class: 'task-edit-button',
      can_focus: true,
      y_align: Clutter.ActorAlign.CENTER,
      child: new St.Icon({
        icon_name: 'document-edit-symbolic',
        icon_size: 12,
      }),
    });
    editButton.opacity = 0;

    if (onEdit) {
      editButton.connect('clicked', () => {
        onEdit(task);
        return Clutter.EVENT_STOP;
      });

      box.connect('notify::hover', () => {
        editButton.opacity = box.hover ? 255 : 0;
      });
    }

    box.add_child(radio);
    box.add_child(textBox);
    if (!isCompleted && onAddSubtask)
      box.add_child(addSubtaskButton);
    box.add_child(editButton);

    const list = isCompleted ? this._completedTasksList : this._activeTasksList;
    list.add_child(box);
    // Clutter copies the parent's direction when adding a child.
    const titleDirection = Pango.find_base_dir(displayTitle, -1);
    if (titleDirection === Pango.Direction.RTL)
      box.set_text_direction(Clutter.TextDirection.RTL);
    else if (titleDirection === Pango.Direction.LTR)
      box.set_text_direction(Clutter.TextDirection.LTR);
  }

  addTask(
    task: GoogleTask,
    onComplete?: (task: GoogleTask) => void,
    onEdit?: (task: GoogleTask) => void,
    onAddSubtask?: (task: GoogleTask) => void,
    depth: number = 0,
  ) {
    this._addTaskRow(task, false, onComplete, undefined, onEdit, onAddSubtask, depth);
  }

  addCompletedTask(
    task: GoogleTask,
    onUncomplete?: (task: GoogleTask) => void,
    onEdit?: (task: GoogleTask) => void,
    depth: number = 0,
  ) {
    this._addTaskRow(task, true, undefined, onUncomplete, onEdit, undefined, depth);
  }

  setCompletedTasks(tasks: GoogleTask[], onUncomplete?: (task: GoogleTask) => void, onEdit?: (task: GoogleTask) => void) {
    this._completedTasksList.destroy_all_children();

    if (tasks.length === 0) {
      this._completedHeaderButton.visible = false;
      this._completedTasksList.visible = false;
      return;
    }

    this._completedHeaderButton.visible = true;
    this._addCompletedTaskTree(tasks, onUncomplete, onEdit);

    this._setCompletedExpanded(this._completedExpanded);
  }

  private _addCompletedTaskTree(
    tasks: GoogleTask[],
    onUncomplete?: (task: GoogleTask) => void,
    onEdit?: (task: GoogleTask) => void,
    depth: number = 0,
  ) {
    for (const task of tasks) {
      if (task.title)
        this.addCompletedTask(task, onUncomplete, onEdit, depth);

      if (task.children && task.children.length > 0)
        this._addCompletedTaskTree(task.children, onUncomplete, onEdit, depth + 1);
    }
  }

  private _setCompletedExpanded(expanded: boolean) {
    this._completedExpanded = expanded;
    this._completedTasksList.visible = this._completedExpanded;
    this._completedChevronIcon.icon_name = this._completedExpanded
      ? 'pan-down-symbolic'
      : 'pan-end-symbolic';
  }

  clearTasks() {
    this._activeTasksList.destroy_all_children();
    this._completedTasksList.destroy_all_children();
    this._completedHeaderButton.visible = false;
    this._setCompletedExpanded(false);
  }
});

type TasksSectionInstance = InstanceType<typeof TasksSection>;

const REFRESH_INTERVAL_SECONDS = 20; // 20 seconds
const REFRESH_INTERVAL_KEY = 'refresh-interval';
const TASK_SORT_ORDER_KEY = 'task-sort-order';
const SHOW_COMPLETED_TASKS_KEY = 'show-completed-tasks';
const TASK_TIMEFRAME_KEY = 'task-timeframe';
type TaskSortOrder = 'my-order' | 'date' | 'deadline' | 'starred-recently' | 'title';
type TaskTimeframe = 'all' | 'today' | 'this-week' | 'this-month';
const VALID_TASK_SORT_ORDERS = new Set<TaskSortOrder>(['my-order', 'date', 'deadline', 'starred-recently', 'title']);
const VALID_TASK_TIMEFRAMES = new Set<TaskTimeframe>(['all', 'today', 'this-week', 'this-month']);

export default class GoogleTasksExtension extends Extension {
  private _tasksSection: TasksSectionInstance | null = null;
  private _tasksManager: GoogleTasksManager | null = null;
  private _settings: Gio.Settings | null = null;
  private _settingsChangedId: number | null = null;
  private _sortOrderChangedId: number | null = null;
  private _showCompletedChangedId: number | null = null;
  private _timeframeChangedId: number | null = null;
  private _placementChangedIds: number[] = [];
  private _refreshTimerId: number | null = null;
  private _taskCompleteRefreshTimerId: number | null = null;
  private _selectedTaskListId: string | null = null;
  private _taskLists: GoogleTaskList[] = [];
  private _activeTasksByListId: Map<string, GoogleTask[]> = new Map();
  private _completedTasksByListId: Map<string, GoogleTask[]> = new Map();

  enable() {
    this._settings = this.getSettings();

    this._tasksSection = new TasksSection(this._settings);
    this._tasksManager = new GoogleTasksManager();
    const dateMenu = Main.panel.statusArea.dateMenu;
    if (!dateMenu) {
      Main.notify('Google Tasks Extension', 'Date menu not found');
      return;
    }

    const displaysSection = '_displaysSection' in dateMenu ? dateMenu._displaysSection : null;
    const displaysBox = displaysSection instanceof St.ScrollView ? displaysSection.get_child() : null;
    const weatherItem = '_weatherItem' in dateMenu ? dateMenu._weatherItem : null;
    const calendar = '_calendar' in dateMenu ? dateMenu._calendar : null;
    const calendarColumn = calendar instanceof Clutter.Actor ? calendar.get_parent() : null;
    const fallbackColumn = '_calendarColumn' in dateMenu ? dateMenu._calendarColumn : null;
    const defaultParent = displaysBox instanceof Clutter.Actor
      ? displaysBox
      : fallbackColumn instanceof Clutter.Actor ? fallbackColumn : calendarColumn;
    const tasksSection = this._tasksSection;
    const settings = this._settings;
    if (displaysSection instanceof St.ScrollView)
      displaysSection.bind_property('visible', tasksSection, 'visible', GObject.BindingFlags.SYNC_CREATE);

    const updatePlacement = () => {
      const placement = getTaskCardPlacement(settings);
      if ((placement === 'above-calendar' || placement === 'below-calendar') && calendar instanceof Clutter.Actor && calendarColumn) {
        if (tasksSection.get_parent() !== calendarColumn) {
          tasksSection.get_parent()?.remove_child(tasksSection);
          calendarColumn.add_child(tasksSection);
        }

        if (placement === 'above-calendar')
          calendarColumn.set_child_below_sibling(tasksSection, calendar);
        else
          calendarColumn.set_child_above_sibling(tasksSection, calendar);
        return;
      }

      if (!defaultParent)
        return;

      if (tasksSection.get_parent() !== defaultParent) {
        tasksSection.get_parent()?.remove_child(tasksSection);
        defaultParent.add_child(tasksSection);
      }
      if (placement === 'above-weather' && weatherItem instanceof Clutter.Actor && weatherItem.get_parent() === defaultParent)
        defaultParent.set_child_below_sibling(tasksSection, weatherItem);
      else
        defaultParent.set_child_above_sibling(tasksSection, null);
    };

    this._placementChangedIds = TASK_CARD_PLACEMENT_KEYS
      .map(key => settings.connect(`changed::${key}`, updatePlacement));
    updatePlacement();

    // this._tasksSection.connect('clicked', () => {
    //   Gio.AppInfo.launch_default_for_uri('https://tasks.google.com/', null);
    //   dateMenu.menu.close();
    // });

    this._tasksSection.connect('add-task-clicked', () => {
      dateMenu.menu.close();
      this._showAddTaskDialog();
    });

    if (this._settings) {
      this._settingsChangedId = this._settings.connect(`changed::${REFRESH_INTERVAL_KEY}`, () => {
        this._startRefreshTimer();
      });

      this._sortOrderChangedId = this._settings.connect(`changed::${TASK_SORT_ORDER_KEY}`, () => {
        this._renderCurrentTaskList();
      });

      this._showCompletedChangedId = this._settings.connect(`changed::${SHOW_COMPLETED_TASKS_KEY}`, () => {
        this._refreshTasks();
      });

      this._timeframeChangedId = this._settings.connect(`changed::${TASK_TIMEFRAME_KEY}`, () => {
        this._renderCurrentTaskList();
      });
    }

    this._refreshTasks();
    this._startRefreshTimer();
  }

  _getRefreshIntervalSeconds() {
    if (!this._settings)
      return REFRESH_INTERVAL_SECONDS;

    const configuredInterval = this._settings.get_int(REFRESH_INTERVAL_KEY);
    return configuredInterval > 0 ? configuredInterval : REFRESH_INTERVAL_SECONDS;
  }

  _showAddTaskDialog(parentTask?: GoogleTask) {
    const dialog = new AddTaskDialog();
    if (parentTask)
      dialog.setDialogTitle('New Subtask');

    dialog.connect('task-created', (_dialog: any, title: string, description: string) => {
      this._onAddTask(
        title,
        description,
        parentTask?.taskListId ?? this._selectedTaskListId ?? undefined,
        parentTask?.id,
      );
    });
    dialog.open();
  }

  async _onAddTask(title: string, description: string, taskListId?: string, parentTaskId?: string) {
    if (!this._tasksManager)
      return;

    try {
      await this._tasksManager.createTask(title, description || undefined, taskListId, parentTaskId);
      this._refreshTasks();
    }
    catch (e) {
      console.error(`Google Tasks: Failed to add task: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  _startRefreshTimer() {
    this._stopRefreshTimer();
    this._refreshTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, this._getRefreshIntervalSeconds(), () => {
      this._refreshTasks();
      return GLib.SOURCE_CONTINUE;
    });
  }

  _stopRefreshTimer() {
    if (this._refreshTimerId !== null) {
      GLib.source_remove(this._refreshTimerId);
      this._refreshTimerId = null;
    }
  }

  _scheduleTaskCompleteRefresh() {
    this._stopTaskCompleteRefreshTimer();
    this._taskCompleteRefreshTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
      this._taskCompleteRefreshTimerId = null;
      this._refreshTasks();
      return GLib.SOURCE_REMOVE;
    });
  }

  _stopTaskCompleteRefreshTimer() {
    if (this._taskCompleteRefreshTimerId !== null) {
      GLib.source_remove(this._taskCompleteRefreshTimerId);
      this._taskCompleteRefreshTimerId = null;
    }
  }

  _renderCurrentTaskList() {
    if (!this._tasksSection)
      return;

    if (this._taskLists.length === 0) {
      this._tasksSection.setTaskLists([], '', () => {});
      this._tasksSection.clearTasks();
      this._tasksSection.addTask({ id: '', title: 'No task lists found', status: 'none' });
      return;
    }

    if (!this._selectedTaskListId || !this._taskLists.some(l => l.id === this._selectedTaskListId))
      this._selectedTaskListId = this._taskLists[0].id;

    const selectedTaskListId = this._selectedTaskListId;
    this._tasksSection.setTaskLists(this._taskLists, selectedTaskListId, (taskListId) => {
      this._selectedTaskListId = taskListId;
      this._renderCurrentTaskList();
    });

    const activeTasks = this._sortTaskTree(
      this._filterTaskTreeByTimeframe(this._buildTaskTree(this._activeTasksByListId.get(selectedTaskListId) ?? [])),
    );
    const showCompletedTasks = this._getShowCompletedTasks();
    const completedTasks = showCompletedTasks
      ? this._sortTaskTree(
          this._filterTaskTreeByTimeframe(this._buildTaskTree(this._completedTasksByListId.get(selectedTaskListId) ?? [])),
        )
      : [];
    this._tasksSection.clearTasks();

    if (activeTasks.length === 0 && (!showCompletedTasks || completedTasks.length === 0)) {
      this._tasksSection.addTask({ id: '', title: 'No tasks found', status: 'none' });
      return;
    }

    this._addTaskTree(activeTasks);

    if (showCompletedTasks)
      this._tasksSection.setCompletedTasks(completedTasks, t => this._onTaskUncompleted(t), t => this._onTaskEdit(t));
  }

  async _refreshTasks() {
    if (!this._tasksSection || !this._tasksManager) {
      Main.notify('Google Tasks Extension', 'Failed to init tasks section or manager.');
      return;
    }

    const includeCompletedTasks = this._getShowCompletedTasks();
    const taskLists = await this._tasksManager.getTaskLists();
    const allTasks = await this._tasksManager.getTasks(includeCompletedTasks);

    // Guard against being disabled while fetching
    if (!this._tasksSection || !this._tasksManager)
      return;

    this._taskLists = taskLists;
    this._activeTasksByListId = new Map(taskLists.map(list => [list.id, []] as [string, GoogleTask[]]));
    this._completedTasksByListId = new Map(taskLists.map(list => [list.id, []] as [string, GoogleTask[]]));

    for (const task of allTasks) {
      if (!task.taskListId)
        continue;

      if (task.status === 'completed') {
        const completedListTasks = this._completedTasksByListId.get(task.taskListId);
        if (completedListTasks)
          completedListTasks.push(task);
      }
      else {
        const activeListTasks = this._activeTasksByListId.get(task.taskListId);
        if (activeListTasks)
          activeListTasks.push(task);
      }
    }

    this._renderCurrentTaskList();
  }

  _buildTaskTree(tasks: GoogleTask[]): GoogleTask[] {
    const taskNodes = new Map<string, GoogleTask>();
    const rootTasks: GoogleTask[] = [];

    for (const task of tasks)
      taskNodes.set(task.id, { ...task, children: [] });

    for (const task of tasks) {
      const taskNode = taskNodes.get(task.id);
      if (!taskNode)
        continue;

      const parentNode = task.parent ? taskNodes.get(task.parent) : null;
      if (parentNode?.children)
        parentNode.children.push(taskNode);
      else
        rootTasks.push(taskNode);
    }

    return rootTasks;
  }

  _filterTaskTreeByTimeframe(tasks: GoogleTask[]): GoogleTask[] {
    if (this._getTaskTimeframe() === 'all')
      return tasks;

    const filteredTasks: GoogleTask[] = [];
    for (const task of tasks) {
      const filteredChildren = task.children ? this._filterTaskTreeByTimeframe(task.children) : [];
      const taskMatches = this._filterTasksByTimeframe([task]).length > 0;

      if (taskMatches) {
        filteredTasks.push(task);
      }
      else if (filteredChildren.length > 0) {
        filteredTasks.push({ ...task, children: filteredChildren });
      }
    }

    return filteredTasks;
  }

  _sortTaskTree(tasks: GoogleTask[]): GoogleTask[] {
    return this._sortTasks(tasks).map(task => ({
      ...task,
      children: task.children ? this._sortTaskTree(task.children) : [],
    }));
  }

  _addTaskTree(tasks: GoogleTask[], depth: number = 0) {
    if (!this._tasksSection)
      return;

    for (const task of tasks) {
      if (task.title) {
        this._tasksSection.addTask(
          task,
          t => this._onTaskCompleted(t),
          t => this._onTaskEdit(t),
          t => this._onAddSubtask(t),
          depth,
        );
      }

      if (task.children && task.children.length > 0)
        this._addTaskTree(task.children, depth + 1);
    }
  }

  _getTaskSortOrder(): TaskSortOrder {
    if (!this._settings)
      return 'my-order';

    const configuredSortOrder = this._settings.get_string(TASK_SORT_ORDER_KEY);
    return VALID_TASK_SORT_ORDERS.has(configuredSortOrder as TaskSortOrder)
      ? configuredSortOrder as TaskSortOrder
      : 'my-order';
  }

  _getShowCompletedTasks(): boolean {
    if (!this._settings)
      return true;

    return this._settings.get_boolean(SHOW_COMPLETED_TASKS_KEY);
  }

  _getTaskTimeframe(): TaskTimeframe {
    if (!this._settings)
      return 'all';

    const configuredTimeframe = this._settings.get_string(TASK_TIMEFRAME_KEY);
    return VALID_TASK_TIMEFRAMES.has(configuredTimeframe as TaskTimeframe)
      ? configuredTimeframe as TaskTimeframe
      : 'all';
  }

  _filterTasksByTimeframe(tasks: GoogleTask[]): GoogleTask[] {
    const timeframe = this._getTaskTimeframe();
    if (timeframe === 'all')
      return tasks;

    const today = this._formatLocalDate(new Date());

    if (timeframe === 'today') {
      return tasks.filter(task => this._getTaskDueDate(task) === today);
    }

    if (timeframe === 'this-week') {
      const now = new Date();
      const dayOfWeek = now.getDay(); // Sunday = 0
      const daysSinceMonday = (dayOfWeek + 6) % 7;
      const startOfWeek = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysSinceMonday);
      const endOfWeek = new Date(startOfWeek.getFullYear(), startOfWeek.getMonth(), startOfWeek.getDate() + 6);
      const startDate = this._formatLocalDate(startOfWeek);
      const endDate = this._formatLocalDate(endOfWeek);

      return tasks.filter((task) => {
        const dueDate = this._getTaskDueDate(task);
        return dueDate !== null && dueDate >= startDate && dueDate <= endDate;
      });
    }

    if (timeframe === 'this-month') {
      const now = new Date();
      const currentYear = now.getFullYear();
      const currentMonth = now.getMonth();

      return tasks.filter((task) => {
        const dueDate = this._getTaskDueDate(task);
        if (!dueDate)
          return false;

        const dueDateParts = dueDate.split('-');
        if (dueDateParts.length !== 3)
          return false;

        const dueYear = Number.parseInt(dueDateParts[0], 10);
        const dueMonth = Number.parseInt(dueDateParts[1], 10) - 1;
        return dueYear === currentYear && dueMonth === currentMonth;
      });
    }

    return tasks;
  }

  _getTaskDueDate(task: GoogleTask): string | null {
    if (!task.due)
      return null;

    const dueDatePrefix = task.due.slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(dueDatePrefix)) {
      const parsedDate = new Date(`${dueDatePrefix}T00:00:00`);
      if (!Number.isNaN(parsedDate.getTime()) && this._formatLocalDate(parsedDate) === dueDatePrefix)
        return dueDatePrefix;
    }

    const parsedTime = Date.parse(task.due);
    if (Number.isNaN(parsedTime))
      return null;

    return this._formatLocalDate(new Date(parsedTime));
  }

  _formatLocalDate(date: Date): string {
    const year = date.getFullYear();
    const month = `${date.getMonth() + 1}`.padStart(2, '0');
    const day = `${date.getDate()}`.padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  _sortTasks(tasks: GoogleTask[]): GoogleTask[] {
    const sortedTasks = [...tasks];
    const sortOrder = this._getTaskSortOrder();

    switch (sortOrder) {
      case 'title':
        sortedTasks.sort((a, b) => a.title.localeCompare(b.title));
        break;
      case 'date':
      case 'starred-recently':
        sortedTasks.sort((a, b) => this._parseTimestamp(b.updated) - this._parseTimestamp(a.updated));
        break;
      case 'deadline':
        sortedTasks.sort((a, b) => this._compareDeadline(a.due, b.due));
        break;
      case 'my-order':
      default:
        sortedTasks.sort((a, b) => this._comparePosition(a.position, b.position));
        break;
    }

    return sortedTasks;
  }

  _parseTimestamp(value?: string): number {
    if (!value)
      return 0;

    const timestamp = Date.parse(value);
    return Number.isNaN(timestamp) ? 0 : timestamp;
  }

  _compareDeadline(left?: string, right?: string): number {
    const leftTimestamp = this._parseTimestamp(left);
    const rightTimestamp = this._parseTimestamp(right);

    if (leftTimestamp === 0 && rightTimestamp === 0)
      return 0;
    if (leftTimestamp === 0)
      return 1;
    if (rightTimestamp === 0)
      return -1;

    return leftTimestamp - rightTimestamp;
  }

  _comparePosition(left?: string, right?: string): number {
    if (!left && !right)
      return 0;
    if (!left)
      return 1;
    if (!right)
      return -1;

    return left.localeCompare(right);
  }

  _onTaskEdit(task: GoogleTask) {
    const dateMenu = Main.panel.statusArea.dateMenu as any;
    if (dateMenu)
      dateMenu.menu.close();

    const dialog = new EditTaskDialog();
    dialog.setTask(task.title, task.notes || '');
    dialog.connect('task-delete-confirmed', () => {
      if (this._tasksManager && task.taskListId)
        void this._deleteTask(task.taskListId, task.id);
    });
    dialog.connect('task-updated', async (_dialog: any, title: string, description: string) => {
      if (!this._tasksManager || !task.taskListId)
        return;
      try {
        await this._tasksManager.updateTask(task.taskListId, task.id, title, description);
        this._refreshTasks();
      }
      catch (e) {
        console.error(`Google Tasks: Failed to update task: ${e instanceof Error ? e.message : String(e)}`);
      }
    });
    dialog.open();
  }

  private async _deleteTask(listId: string, taskId: string) {
    const manager = this._tasksManager;
    if (!manager)
      return;

    try {
      await manager.deleteTask(listId, taskId);
      if (this._tasksManager === manager)
        await this._refreshTasks();
    }
    catch (error) {
      if (this._tasksManager === manager)
        Main.notifyError('Could not delete task', error instanceof Error ? error.message : String(error));
    }
  }

  _onAddSubtask(task: GoogleTask) {
    const dateMenu = Main.panel.statusArea.dateMenu as any;
    if (dateMenu)
      dateMenu.menu.close();

    this._showAddTaskDialog(task);
  }

  async _onTaskCompleted(task: GoogleTask) {
    if (!this._tasksManager || !task.taskListId)
      return;

    try {
      await this._tasksManager.completeTask(task.taskListId, task.id);
      // Brief delay so the completed animation is visible before refreshing
      this._scheduleTaskCompleteRefresh();
    }
    catch (e) {
      console.error(`Google Tasks: Failed to mark task completed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async _onTaskUncompleted(task: GoogleTask) {
    if (!task.taskListId)
      return;

    const taskListId = task.taskListId;

    const completedTasks = this._completedTasksByListId.get(taskListId);
    if (completedTasks) {
      const taskIndex = completedTasks.findIndex(t => t.id === task.id);
      if (taskIndex >= 0)
        completedTasks.splice(taskIndex, 1);
    }

    const activeTasks = this._activeTasksByListId.get(taskListId);
    if (activeTasks)
      activeTasks.push({ ...task, status: 'needsAction' });

    this._renderCurrentTaskList();

    if (!this._tasksManager)
      return;

    try {
      await this._tasksManager.uncompleteTask(taskListId, task.id);
      this._refreshTasks();
    }
    catch (e) {
      console.error(`Google Tasks: Failed to mark task unfinished: ${e instanceof Error ? e.message : String(e)}`);
      this._refreshTasks();
    }
  }

  disable() {
    this._stopRefreshTimer();
    this._stopTaskCompleteRefreshTimer();

    if (this._settings && this._settingsChangedId !== null) {
      this._settings.disconnect(this._settingsChangedId);
      this._settingsChangedId = null;
    }

    if (this._settings && this._sortOrderChangedId !== null) {
      this._settings.disconnect(this._sortOrderChangedId);
      this._sortOrderChangedId = null;
    }

    if (this._settings && this._showCompletedChangedId !== null) {
      this._settings.disconnect(this._showCompletedChangedId);
      this._showCompletedChangedId = null;
    }

    if (this._settings && this._timeframeChangedId !== null) {
      this._settings.disconnect(this._timeframeChangedId);
      this._timeframeChangedId = null;
    }

    for (const id of this._placementChangedIds)
      this._settings?.disconnect(id);
    this._placementChangedIds = [];
    this._settings = null;

    this._selectedTaskListId = null;
    this._taskLists = [];
    this._activeTasksByListId.clear();
    this._completedTasksByListId.clear();

    if (this._tasksManager) {
      this._tasksManager.destroy();
      this._tasksManager = null;
    }

    if (this._tasksSection) {
      this._tasksSection.destroy();
      this._tasksSection = null;
    }
  }
}
