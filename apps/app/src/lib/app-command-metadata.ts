import {
  QUESTION_SELECT_APP_COMMAND_IDS,
  PANE_FOCUS_APP_COMMAND_IDS,
  THREAD_JUMP_APP_COMMAND_IDS,
  type AppCommandId,
} from "@bb/domain";
import { getUiLocale } from "./ui-i18n";

interface AppCommandMetadata {
  command: AppCommandId;
  description: string;
  label: string;
  paletteVisible: boolean;
}

export type AppCommandGroupId =
  | "threads"
  | "window"
  | "workspace"
  | "composer"
  | "browser"
  | "questions";

interface AppCommandGroup {
  commands: readonly AppCommandMetadata[];
  id: AppCommandGroupId;
  label: string;
}

function command(
  id: AppCommandId,
  label: string,
  description: string,
): AppCommandMetadata {
  return { command: id, description, label, paletteVisible: true };
}

function paletteHiddenCommand(
  id: AppCommandId,
  label: string,
  description: string,
): AppCommandMetadata {
  return { command: id, description, label, paletteVisible: false };
}

const ENGLISH_APP_COMMAND_GROUPS: readonly AppCommandGroup[] = [
  {
    id: "threads",
    label: "Threads",
    commands: [
      command(
        "thread.new",
        "New thread",
        "Start a thread in the active project.",
      ),
      command(
        "thread.search",
        "Search threads",
        "Search threads in the quick palette.",
      ),
      command("thread.rename", "Rename thread", "Rename the focused thread."),
      command(
        "thread.archive",
        "Archive thread",
        "Archive the focused thread.",
      ),
      command(
        "thread.markRead",
        "Mark thread read or unread",
        "Mark the focused thread read or unread.",
      ),
      command(
        "thread.pin",
        "Pin or unpin thread",
        "Pin or unpin the focused thread.",
      ),
      command(
        "thread.previous",
        "Previous thread",
        "Open the previous visible sidebar thread.",
      ),
      command(
        "thread.next",
        "Next thread",
        "Open the next visible sidebar thread.",
      ),
      ...THREAD_JUMP_APP_COMMAND_IDS.map((id, index) =>
        paletteHiddenCommand(
          id,
          `Open thread ${index + 1}`,
          `Open visible sidebar thread ${index + 1}.`,
        ),
      ),
    ],
  },
  {
    id: "window",
    label: "Window and layout",
    commands: [
      paletteHiddenCommand(
        "palette.open",
        "Open quick palette",
        "Search and run bb commands from the keyboard.",
      ),
      command("window.new", "New window", "Open another bb desktop window."),
      command(
        "window.find",
        "Find in window",
        "Search the text shown in the current bb desktop window.",
      ),
      command(
        "window.reload",
        "Reload window",
        "Reload the current bb desktop window.",
      ),
      paletteHiddenCommand(
        "window.forceReload",
        "Force reload window",
        "Reload the current bb desktop window, bypassing the cache.",
      ),
      command("history.back", "Go back", "Go back in this window's history."),
      command(
        "history.forward",
        "Go forward",
        "Go forward in this window's history.",
      ),
      command(
        "app.back",
        "Back to app",
        "Return from Settings, Plugins, Skills, or a plugin page with its own sidebar to the app.",
      ),
      command("settings.open", "Open settings", "Open bb settings."),
      command(
        "settings.openServers",
        "Open server settings",
        "Open settings to add or manage bb servers.",
      ),
      paletteHiddenCommand(
        "settings.search",
        "Search settings",
        "Focus the search field on the Settings page.",
      ),
      command(
        "sidebar.toggle",
        "Toggle sidebar",
        "Show or hide the app sidebar.",
      ),
      command(
        "panel.previousTab",
        "Previous panel tab",
        "Select the previous visible right-panel tab, wrapping across panel splits.",
      ),
      command(
        "panel.nextTab",
        "Next panel tab",
        "Select the next visible right-panel tab, wrapping across panel splits.",
      ),
      command(
        "panel.previousNewTabItem",
        "Previous New tab item",
        "Focus the previous search, action, or recent item on the selected New tab page.",
      ),
      command(
        "panel.nextNewTabItem",
        "Next New tab item",
        "Focus the next search, action, or recent item on the selected New tab page.",
      ),
      command(
        "panel.newTab",
        "New panel tab",
        "Open a tab in the secondary panel.",
      ),
      command(
        "panel.reopenClosedTab",
        "Reopen closed panel tab",
        "Reopen the most recently closed secondary panel tab.",
      ),
      command(
        "panel.close",
        "Close panel tab",
        "Close the active panel tab or terminal.",
      ),
      command(
        "panel.toggle",
        "Toggle panel",
        "Show or hide the secondary panel.",
      ),
      command(
        "panel.fullScreen.toggle",
        "Toggle panel full screen",
        "Expand the right panel over the conversation, or restore the conversation.",
      ),
      command(
        "pane.focus.left",
        "Focus chat pane left",
        "Focus the chat pane to the left of the current pane.",
      ),
      command(
        "pane.focus.right",
        "Focus chat pane right",
        "Focus the chat pane to the right of the current pane.",
      ),
      command(
        "pane.focus.up",
        "Focus chat pane up",
        "Focus the chat pane above the current pane.",
      ),
      command(
        "pane.focus.down",
        "Focus chat pane down",
        "Focus the chat pane below the current pane.",
      ),
      command(
        "pane.focus.previous",
        "Focus previous chat pane",
        "Focus the previous chat pane in reading order.",
      ),
      command(
        "pane.focus.next",
        "Focus next chat pane",
        "Focus the next chat pane in reading order.",
      ),
      ...PANE_FOCUS_APP_COMMAND_IDS.map((id, index) =>
        paletteHiddenCommand(
          id,
          `Focus chat pane ${index + 1}`,
          `Focus chat pane ${index + 1} in reading order.`,
        ),
      ),
      command(
        "pane.maximize.toggle",
        "Toggle focused chat pane size",
        "Maximize the focused chat pane or restore its split layout.",
      ),
      command(
        "pane.close",
        "Close focused chat pane",
        "Close the focused chat pane when more than one is open.",
      ),
      command(
        "logs.openServerDaemon",
        "Open local logs",
        "Open local desktop, server, and host daemon logs.",
      ),
      command(
        "dataDirectory.open",
        "Open data directory",
        "Reveal the bb data directory in the system file manager.",
      ),
      command(
        "notifications.open",
        "Show all notifications",
        "Open the notification center to read and clear past notifications.",
      ),
      command(
        "plugins.enterSafeMode",
        "Turn on plugin safe mode",
        "Stop every plugin you installed, keeping each plugin's enabled setting. Plugins included with bb keep running.",
      ),
      command(
        "plugins.exitSafeMode",
        "Turn off plugin safe mode",
        "Restart the plugins that were enabled before safe mode.",
      ),
      command(
        "plugins.pruneCache",
        "Clean up plugin cache",
        "Delete cached plugin versions that no installed plugin uses, such as versions left by earlier bb releases.",
      ),
    ],
  },
  {
    id: "workspace",
    label: "Workspace",
    commands: [
      command(
        "file.quickOpen",
        "Quick open file",
        "Search workspace files in a new panel tab.",
      ),
      command(
        "terminal.open",
        "Open terminal",
        "Open a terminal in the secondary panel.",
      ),
      command(
        "terminal.find",
        "Find in terminal",
        "Search the focused terminal scrollback.",
      ),
      command(
        "workspace.openPreferred",
        "Open in preferred app",
        "Open the workspace in the preferred editor or terminal.",
      ),
    ],
  },
  {
    id: "composer",
    label: "Composer and models",
    commands: [
      command(
        "composer.focus",
        "Focus composer",
        "Focus the active composer's input and move the caret to the end.",
      ),
      command(
        "modelPicker.toggle",
        "Toggle model picker",
        "Open or close the focused composer's model picker.",
      ),
      paletteHiddenCommand(
        "modelPicker.cycleModel",
        "Cycle model forward",
        "Select the next model of the composer's provider, wrapping at the end.",
      ),
      paletteHiddenCommand(
        "modelPicker.cycleModelBackward",
        "Cycle model backward",
        "Select the previous model of the composer's provider, wrapping at the beginning.",
      ),
      paletteHiddenCommand(
        "modelPicker.cycleProvider",
        "Cycle provider forward",
        "Select the next provider for the composer, wrapping at the end.",
      ),
      paletteHiddenCommand(
        "modelPicker.cycleProviderBackward",
        "Cycle provider backward",
        "Select the previous provider for the composer, wrapping at the beginning.",
      ),
      paletteHiddenCommand(
        "modelPicker.cycleReasoning",
        "Cycle reasoning effort forward",
        "Select the next higher supported reasoning effort, wrapping after the highest.",
      ),
      paletteHiddenCommand(
        "modelPicker.cycleReasoningBackward",
        "Cycle reasoning effort backward",
        "Select the next lower supported reasoning effort, wrapping before the lowest.",
      ),
    ],
  },
  {
    id: "browser",
    label: "Browser",
    commands: [
      command(
        "browser.focusLocation",
        "Focus location",
        "Focus the embedded browser address bar.",
      ),
      command(
        "browser.reload",
        "Reload page",
        "Reload the active embedded browser page.",
      ),
      command(
        "browser.find",
        "Find in page",
        "Open the find bar for the active embedded browser page.",
      ),
    ],
  },
  {
    id: "questions",
    label: "Questions",
    commands: [
      ...QUESTION_SELECT_APP_COMMAND_IDS.map((id, index) =>
        paletteHiddenCommand(
          id,
          `Choose answer ${index + 1}`,
          `Choose visible answer ${index + 1} when bb asks a question.`,
        ),
      ),
      paletteHiddenCommand(
        "question.submit",
        "Submit answers or go to the next question",
        "Press the question card's Next or Submit button.",
      ),
      paletteHiddenCommand(
        "question.previous",
        "Previous question",
        "Show the previous question on a card with several questions.",
      ),
      paletteHiddenCommand(
        "question.next",
        "Next question",
        "Show the next question without submitting.",
      ),
      paletteHiddenCommand(
        "question.cancel",
        "Cancel question",
        "Press the question card's Cancel button.",
      ),
    ],
  },
];

const JA_GROUP_LABELS: Record<AppCommandGroupId, string> = {
  threads: "スレッド",
  window: "ウィンドウとレイアウト",
  workspace: "ワークスペース",
  composer: "コンポーザーとモデル",
  browser: "ブラウザ",
  questions: "質問",
};

const JA_COMMAND_METADATA: Readonly<
  Record<string, { description: string; label: string }>
> = {
  "thread.new": {
    label: "新しいスレッド",
    description: "アクティブなプロジェクトでスレッドを開始します。",
  },
  "thread.search": {
    label: "スレッドを検索",
    description: "クイックパレットでスレッドを検索します。",
  },
  "thread.rename": {
    label: "スレッド名を変更",
    description: "フォーカス中のスレッドの名前を変更します。",
  },
  "thread.archive": {
    label: "スレッドをアーカイブ",
    description: "フォーカス中のスレッドをアーカイブします。",
  },
  "thread.markRead": {
    label: "スレッドを既読または未読にする",
    description: "フォーカス中のスレッドを既読または未読にします。",
  },
  "thread.pin": {
    label: "スレッドをピン留めまたは解除",
    description: "フォーカス中のスレッドをピン留めまたは解除します。",
  },
  "thread.previous": {
    label: "前のスレッド",
    description: "サイドバーに表示されている前のスレッドを開きます。",
  },
  "thread.next": {
    label: "次のスレッド",
    description: "サイドバーに表示されている次のスレッドを開きます。",
  },
  "palette.open": {
    label: "クイックパレットを開く",
    description: "キーボードから bbのコマンドを検索して実行します。",
  },
  "window.new": {
    label: "新しいウィンドウ",
    description: "bbデスクトップのウィンドウをもう1つ開きます。",
  },
  "window.find": {
    label: "ウィンドウ内を検索",
    description:
      "現在の bbデスクトップウィンドウに表示されているテキストを検索します。",
  },
  "window.reload": {
    label: "ウィンドウを再読み込み",
    description: "現在の bbデスクトップウィンドウを再読み込みします。",
  },
  "window.forceReload": {
    label: "ウィンドウを強制再読み込み",
    description:
      "キャッシュをバイパスして、現在の bbデスクトップウィンドウを再読み込みします。",
  },
  "history.back": {
    label: "戻る",
    description: "このウィンドウの履歴で前に戻ります。",
  },
  "history.forward": {
    label: "進む",
    description: "このウィンドウの履歴で次に進みます。",
  },
  "app.back": {
    label: "アプリに戻る",
    description:
      "独自のサイドバーを持つ設定、プラグイン、スキル、またはプラグインページからアプリに戻ります。",
  },
  "settings.open": {
    label: "設定を開く",
    description: "bbの設定を開きます。",
  },
  "settings.openServers": {
    label: "サーバー設定を開く",
    description: "bbサーバーを追加または管理するための設定を開きます。",
  },
  "settings.search": {
    label: "設定を検索",
    description: "設定ページの検索フィールドにフォーカスします。",
  },
  "sidebar.toggle": {
    label: "サイドバーの表示を切り替え",
    description: "アプリのサイドバーを表示または非表示にします。",
  },
  "panel.previousTab": {
    label: "前のパネルタブ",
    description:
      "パネルの分割をまたいで、表示されている前の右パネルタブを選択します。",
  },
  "panel.nextTab": {
    label: "次のパネルタブ",
    description:
      "パネルの分割をまたいで、表示されている次の右パネルタブを選択します。",
  },
  "panel.previousNewTabItem": {
    label: "前の「新しいタブ」項目",
    description:
      "選択中の「新しいタブ」ページで、前の検索、アクション、または最近の項目にフォーカスします。",
  },
  "panel.nextNewTabItem": {
    label: "次の「新しいタブ」項目",
    description:
      "選択中の「新しいタブ」ページで、次の検索、アクション、または最近の項目にフォーカスします。",
  },
  "panel.newTab": {
    label: "新しいパネルタブ",
    description: "セカンダリパネルでタブを開きます。",
  },
  "panel.reopenClosedTab": {
    label: "閉じたパネルタブを再度開く",
    description: "最近閉じたセカンダリパネルのタブを再度開きます。",
  },
  "panel.close": {
    label: "パネルタブを閉じる",
    description: "アクティブなパネルタブまたはターミナルを閉じます。",
  },
  "panel.toggle": {
    label: "パネルの表示を切り替え",
    description: "セカンダリパネルを表示または非表示にします。",
  },
  "panel.fullScreen.toggle": {
    label: "パネルの全画面表示を切り替え",
    description: "右パネルを会話の上に拡大するか、会話表示に戻します。",
  },
  "pane.focus.left": {
    label: "左のチャットペインにフォーカス",
    description: "現在のペインの左にあるチャットペインにフォーカスします。",
  },
  "pane.focus.right": {
    label: "右のチャットペインにフォーカス",
    description: "現在のペインの右にあるチャットペインにフォーカスします。",
  },
  "pane.focus.up": {
    label: "上のチャットペインにフォーカス",
    description: "現在のペインの上にあるチャットペインにフォーカスします。",
  },
  "pane.focus.down": {
    label: "下のチャットペインにフォーカス",
    description: "現在のペインの下にあるチャットペインにフォーカスします。",
  },
  "pane.focus.previous": {
    label: "前のチャットペインにフォーカス",
    description: "読み順で前のチャットペインにフォーカスします。",
  },
  "pane.focus.next": {
    label: "次のチャットペインにフォーカス",
    description: "読み順で次のチャットペインにフォーカスします。",
  },
  "pane.maximize.toggle": {
    label: "フォーカス中のチャットペインのサイズを切り替え",
    description:
      "フォーカス中のチャットペインを最大化するか、分割レイアウトに戻します。",
  },
  "pane.close": {
    label: "フォーカス中のチャットペインを閉じる",
    description:
      "複数のペインが開いているとき、フォーカス中のチャットペインを閉じます。",
  },
  "logs.openServerDaemon": {
    label: "ローカルログを開く",
    description:
      "ローカルのデスクトップ、サーバー、ホストデーモンのログを開きます。",
  },
  "dataDirectory.open": {
    label: "データディレクトリを開く",
    description:
      "システムのファイルマネージャーで bbのデータディレクトリを表示します。",
  },
  "notifications.open": {
    label: "すべての通知を表示",
    description: "通知センターを開き、過去の通知を読んだり消去したりします。",
  },
  "plugins.enterSafeMode": {
    label: "プラグインのセーフモードをオンにする",
    description:
      "インストールしたすべてのプラグインを停止し、各プラグインの有効設定は保持します。bbに付属するプラグインは実行を続けます。",
  },
  "plugins.exitSafeMode": {
    label: "プラグインのセーフモードをオフにする",
    description: "セーフモードの前に有効だったプラグインを再起動します。",
  },
  "plugins.pruneCache": {
    label: "プラグインキャッシュを整理",
    description:
      "インストール済みのどのプラグインも使用していないキャッシュ済みのプラグインバージョン（以前の bbリリースで残ったものなど）を削除します。",
  },
  "file.quickOpen": {
    label: "ファイルをクイックオープン",
    description: "新しいパネルタブでワークスペースのファイルを検索します。",
  },
  "terminal.open": {
    label: "ターミナルを開く",
    description: "セカンダリパネルでターミナルを開きます。",
  },
  "terminal.find": {
    label: "ターミナル内を検索",
    description: "フォーカス中のターミナルのスクロールバックを検索します。",
  },
  "workspace.openPreferred": {
    label: "優先アプリで開く",
    description: "ワークスペースを優先エディターまたはターミナルで開きます。",
  },
  "composer.focus": {
    label: "コンポーザーにフォーカス",
    description:
      "アクティブなコンポーザーの入力にフォーカスし、カーソルを末尾に移動します。",
  },
  "modelPicker.toggle": {
    label: "モデル選択の表示を切り替え",
    description: "フォーカス中のコンポーザーのモデル選択を開くか閉じます。",
  },
  "modelPicker.cycleModel": {
    label: "次のモデルに切り替え",
    description:
      "コンポーザーのプロバイダーの次のモデルを選択し、末尾で先頭に戻ります。",
  },
  "modelPicker.cycleModelBackward": {
    label: "前のモデルに切り替え",
    description:
      "コンポーザーのプロバイダーの前のモデルを選択し、先頭で末尾に戻ります。",
  },
  "modelPicker.cycleProvider": {
    label: "次のプロバイダーに切り替え",
    description:
      "コンポーザーの次のプロバイダーを選択し、末尾で先頭に戻ります。",
  },
  "modelPicker.cycleProviderBackward": {
    label: "前のプロバイダーに切り替え",
    description:
      "コンポーザーの前のプロバイダーを選択し、先頭で末尾に戻ります。",
  },
  "modelPicker.cycleReasoning": {
    label: "推論エフォートを次に切り替え",
    description:
      "サポートされている次に高い推論エフォートを選択し、最高値の後は先頭に戻ります。",
  },
  "modelPicker.cycleReasoningBackward": {
    label: "推論エフォートを前に切り替え",
    description:
      "サポートされている次に低い推論エフォートを選択し、最低値の前は末尾に戻ります。",
  },
  "browser.focusLocation": {
    label: "アドレスバーにフォーカス",
    description: "埋め込みブラウザのアドレスバーにフォーカスします。",
  },
  "browser.reload": {
    label: "ページを再読み込み",
    description: "アクティブな埋め込みブラウザのページを再読み込みします。",
  },
  "browser.find": {
    label: "ページ内を検索",
    description: "アクティブな埋め込みブラウザのページの検索バーを開きます。",
  },
  "question.submit": {
    label: "回答を送信するか次の質問へ",
    description: "質問カードの「次へ」または「送信」ボタンを押します。",
  },
  "question.previous": {
    label: "前の質問",
    description: "複数の質問があるカードで前の質問を表示します。",
  },
  "question.next": {
    label: "次の質問",
    description: "送信せずに次の質問を表示します。",
  },
  "question.cancel": {
    label: "質問をキャンセル",
    description: "質問カードの「キャンセル」ボタンを押します。",
  },
};

function localizeCommand(metadata: AppCommandMetadata): AppCommandMetadata {
  const mapped = JA_COMMAND_METADATA[metadata.command];
  if (mapped !== undefined) return { ...metadata, ...mapped };
  const thread = /^Open thread (\d+)$/u.exec(metadata.label);
  if (thread !== null) {
    return {
      ...metadata,
      label: `スレッド${thread[1]}を開く`,
      description: `サイドバーに表示されているスレッド${thread[1]}を開きます。`,
    };
  }
  const pane = /^Focus chat pane (\d+)$/u.exec(metadata.label);
  if (pane !== null) {
    return {
      ...metadata,
      label: `チャットペイン${pane[1]}にフォーカス`,
      description: `読み順でチャットペイン${pane[1]}にフォーカスします。`,
    };
  }
  const answer = /^Choose answer (\d+)$/u.exec(metadata.label);
  if (answer !== null) {
    return {
      ...metadata,
      label: `回答${answer[1]}を選択`,
      description: `bbから質問されたときに、表示されている回答${answer[1]}を選択します。`,
    };
  }
  return metadata;
}

export const APP_COMMAND_GROUPS: readonly AppCommandGroup[] =
  getUiLocale() === "ja"
    ? ENGLISH_APP_COMMAND_GROUPS.map((group) => ({
        ...group,
        label: JA_GROUP_LABELS[group.id],
        commands: group.commands.map(localizeCommand),
      }))
    : ENGLISH_APP_COMMAND_GROUPS;
