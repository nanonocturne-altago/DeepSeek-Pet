// ============================================================================
// 挂件菜单 + 点击音效系统（移植自插件 A dsh-whale-widget 的汉堡菜单）。
// ============================================================================
//
// 职责：
// 1. 悬停宠物 → 右上角三点按钮（React 渲染，样式由本模块注入）→ 点击弹出菜单面板
//    （plain DOM 挂 document.body，React 不接管，避免被重渲染销毁）。
//    菜单行：大小（scale 0.6–2.5 滑块 + 1–20 数字）、音效（小黄鸭/音效1）、
//    音量（0–1 滑块 + 百分比）、用量（小鲸鱼记账 / 实时·令牌）。
// 2. 设置持久化：GET/PUT /dsh-pet-7340/widget-settings（sound/vol/soundSet/usageMode/scale）。
// 3. 按压/松手音效：duck=Ya1/Ya2、fx1=D1/D2，含长按/短按时序控制（同插件 A）。
//
// DOM 结构（三块均只建一次、挂 document.body，React 不接管）：
//   <style data-plugin-css="dsh-pet/menu"> —— 本模块注入的唯一样式表（menuCss 拼接）
//   <div class="dsh-pet-menu">            —— 菜单面板：鸣谢按钮 + 大小/音效/音量/间隔/用量 5 行
//   <div class="dsh-pet-credits">         —— 鸣谢弹窗（超链接列表 + 页脚 + X 关闭）
//   <div class="dsh-pet-apibox">          —— API key 更新弹窗（密码输入框 + 清空/更新 + X）
//
// 与其它模块的关系：
//   - pet.ts（PetCard/PetMulti）：调用 ensureMenu/toggleMenu/petPressDown/loadWidgetSettings；
//     注册 onScaleChanged（即时缩放）、onSettingsLoaded（初始化 scale）、onUsageModeChanged
//     （切换用量模式时立即刷新余额）；汉堡按钮由 pet.ts 渲染，点击时以按钮的视口矩形
//     （getBoundingClientRect）调用 toggleMenu。
//   - host 侧（DSH 运行时插件后端）：GET/PUT /dsh-pet-7340/widget-settings（widget-settings.json
//     持久化）、GET /dsh-pet-7340/sound-sets（扫描 assets/sound 目录）、
//     POST /dsh-pet-7340/open-sound-dir、PUT/DELETE /dsh-pet-7340/api-key。
//   - bubble.ts/balance.ts：经 usageModeHandlers 间接联动（用量模式切换 → 余额气泡刷新）。
//
// 已知坑：
//   - 菜单/弹窗 z-index 必须 2147483647（int32 上限）：宠物舞台往往叠得很高，不够大时
//     点击会被宠物层/宿主页面拦截；且面板挂 body、汉堡按钮在宠物 DOM 树内，
//     两层之间必须靠 z-index + contains() 判定协作。
//   - 面板只挂一次（menuBox 单例、ensureMenu 幂等），重复挂载不会重复创建。
//   - 打开位置默认在按钮上方；宠物贴近屏幕顶部、上方空间不足时自动翻转到按钮下方
//     （positionMenu，用面板 offsetHeight 估算翻转空间）。
//   - 菜单「点击外部关闭」监听 document pointerdown：鸣谢/API 弹窗视为菜单流程内部
//     （点弹窗不关菜单）；两个弹窗各自另有独立的「外部点击关闭」监听。
//   - 音效 URL 带 ?set=<组名> 查询串区分缓存；组名来自 assets/sound 目录扫描，
//     命名规则 <组名>-1.mp3/<组名>-2.mp3（本插件映射为 press/release）。
//   - saveSettings 是 fire-and-forget（void fetch），失败静默，下次启动回落内存值/默认值。
// ============================================================================

/** 挂件设置（与 host 侧 widget-settings.json 同构） */
export interface WidgetSettings {
  /** 是否开启按压/松手音效（音量调为 0 时联动置 false，>0 联动置 true） */
  sound: boolean;
  /** 音量 0–1（保留 2 位小数），与 sound 开关联动 */
  vol: number;
  /** 音效组名（动态：assets/sound 目录扫描发现，命名 <组名>-1/-2.mp3） */
  soundSet: string;
  /** 用量模式：ledger=本地小鲸鱼记账（默认）/ token=API 实时（官方接口查询） */
  usageMode: 'ledger' | 'token';
  /** 宠物视觉缩放倍数（0.6–2.5；不影响配置里的 px 尺寸，只是显示缩放，同插件 A 语义） */
  scale: number;
  /** 动画链间隔（秒）：每个动画播完后、下一个动画开始前的停顿时长，0=无间隔（默认，当前行为） */
  intervalSec: number;
  /** 气泡全局开关（移植自插件 A v0.3.0）：false 时余额气泡永不显示（事件触发也压住） */
  bubbleOn: boolean;
  /** 峰谷文案样式（移植自插件 A v0.3.0 峰谷模块）：default=高峰时段/空闲时段、liangwen=梁文峰谷、
   *  qiangqiang=!?强强?!、count=倒计时（距下次切换）、mini=峰/谷（默认，保持既有外观） */
  peakMode: 'default' | 'liangwen' | 'qiangqiang' | 'count' | 'mini';
  /** 余额预警开关（移植自插件 A v0.3.0）：余额低于 alertThreshold 时气泡显示预警行 */
  alertOn: boolean;
  /** 余额预警阈值（元）：余额低于该值时触发预警（仅 alertOn 开启时生效） */
  alertThreshold: number;
  /** 今日预算开关（移植自插件 A v0.3.0）：今日已用超过 budgetLimit 时气泡显示超支提醒 */
  budgetOn: boolean;
  /** 今日预算金额（元/日）：今日已用超过该值时触发提醒（仅 budgetOn 开启时生效） */
  budgetLimit: number;
  /** 服务商/提供方 id（多服务商支持，移植自插件 A v0.3.0 自定义 API 模型）：默认 deepseek；
   *  决定余额查询走哪个厂商接口与 API 弹窗填哪个 key */
  provider: string;
  /** 自定义提供方的接口地址（仅 provider=custom 时使用）：OpenAI 兼容网关根地址，
   *  如 http://127.0.0.1:11434/v1；余额接口按其拼接 /v1/dashboard/billing/subscription */
  customBaseUrl: string;
  /** host 判定：当前提供方是否有余额查询接口（false = 记账行显示灰色不可点长按钮，
   *  余额/记账/预警预算在该厂商下均不可用） */
  balanceSupported?: boolean;
}

// 设置持久化接口（host 侧 widget-settings.json）；插件专属相对路径
const SETTINGS_URL = '/dsh-pet-7340/widget-settings';
// 按压/松手音效静态前缀；实际资源 press.mp3/release.mp3，用 ?set=<组名> 区分音效组缓存
const SOUND_BASE = '/dsh-pet-7340/sound';
// 宠物缩放下限/上限（同插件 A 语义）
const MIN_SCALE = 0.6;
const MAX_SCALE = 2.5;
/** 动画链间隔上限（秒）：滑块最左 = 90s，最右 = 0s（当前行为） */
const MAX_INTERVAL_SEC = 90;

// 模块级内存设置（本模块单一数据源）：启动时取默认值，loadWidgetSettings 用持久化值覆盖；
// 之后每次 setXxx 都同步「内存 + PUT 持久化」，外部模块只读（getWidgetSettings）。
let settings: WidgetSettings = {
  sound: true,
  vol: 0.9,
  soundSet: 'duck',
  usageMode: 'ledger',
  scale: 1,
  intervalSec: 0,
  bubbleOn: true,
  peakMode: 'mini',
  alertOn: false,
  alertThreshold: 10,
  budgetOn: false,
  budgetLimit: 5,
  provider: 'deepseek',
  customBaseUrl: '',
};
/** 用量模式变化回调（PetMulti 注册：立即刷新余额） */
const usageModeHandlers = new Set<() => void>();
/** 气泡相关设置变化回调（pet.ts 注册：气泡开关/峰谷样式切换后强制重渲染） */
const bubbleSettingHandlers = new Set<() => void>();
/** 大小缩放变化回调（PetCard 注册：即时生效） */
const scaleHandlers = new Set<(scale: number) => void>();
/** 设置初始化完成回调（PetCard 注册：拿持久化 scale 初始化） */
const settingsLoadedHandlers = new Set<(s: WidgetSettings) => void>();

// ---- 订阅/取值 API（pet.ts 等外部模块调用；均返回取消订阅函数，组件卸载时调用防泄漏） ----

/**
 * 订阅用量模式变化。
 * @param fn 切换 ledger/token 后立即回调（PetMulti 用它刷新余额气泡）
 * @returns 取消订阅函数（调用即从集合移除）
 */
export function onUsageModeChanged(fn: () => void): () => void {
  usageModeHandlers.add(fn);
  return () => usageModeHandlers.delete(fn);
}
/**
 * 订阅气泡相关设置变化（气泡全局开关 / 峰谷样式切换）。
 * @param fn 变化时回调（pet.ts 用它强制重渲染，气泡显隐/文案即时生效）
 * @returns 取消订阅函数
 */
export function onBubbleSettingChanged(fn: () => void): () => void {
  bubbleSettingHandlers.add(fn);
  return () => bubbleSettingHandlers.delete(fn);
}
/**
 * 订阅宠物缩放变化。
 * @param fn 缩放值（0.6–2.5）变化时回调（PetCard 即时应用视觉缩放）
 * @returns 取消订阅函数
 */
export function onScaleChanged(fn: (scale: number) => void): () => void {
  scaleHandlers.add(fn);
  return () => scaleHandlers.delete(fn);
}
/**
 * 订阅设置首次加载完成。
 * @param fn 持久化设置载入后回调一次（PetCard 拿持久化 scale 初始化，而非默认 1）
 * @returns 取消订阅函数
 */
export function onSettingsLoaded(fn: (s: WidgetSettings) => void): () => void {
  settingsLoadedHandlers.add(fn);
  return () => settingsLoadedHandlers.delete(fn);
}

/**
 * 读取当前内存设置（同步、非阻塞）。
 * @returns 当前 WidgetSettings 引用（只读约定：外部不要直接改这个对象，请走 setXxx 入口）
 */
export function getWidgetSettings(): WidgetSettings {
  return settings;
}

/**
 * 设置持久化入口：先合并更新内存设置，再整体 PUT 到 host 的 widget-settings.json。
 * 持久化流程：settings = {...settings, ...patch} → fire-and-forget PUT（不 await，避免卡 UI）
 *   → 失败静默（下次启动回落内存值/默认值，见 loadWidgetSettings）。
 * @param patch 只包含变化字段的部分设置（内部与完整 settings 合并后全量提交）
 * @副作用 修改模块级 settings；发起一次 PUT 请求
 */
function saveSettings(patch: Partial<WidgetSettings>): void {
  settings = { ...settings, ...patch };
  try {
    // 读 PUT 响应：host 回传 balanceSupported（provider 可能变化 → 记账行按钮形态随之切换）
    void fetch(SETTINGS_URL, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    })
      .then(async (r) => {
        if (!r.ok) return;
        const raw = (await r.json().catch(() => null)) as Record<string, unknown> | null;
        const s = (
          raw && typeof raw === 'object' ? ((raw.settings as Record<string, unknown> | undefined) ?? raw) : null
        ) as Record<string, unknown> | null;
        if (s && typeof s.balanceSupported === 'boolean') {
          settings = { ...settings, balanceSupported: s.balanceSupported };
          applyBalanceSupport();
        }
      })
      .catch(() => undefined);
  } catch {
    /* 持久化失败静默：下次加载回落内存值/默认值 */
  }
}

// ============================ 音效系统（移植自插件 A） ============================
// 模型：两个常驻 Audio（按压 pressAudio / 松手 releaseAudio）。
// 时序状态机（按压周期内 4 个旗标）：按下 → playPress（复位旗标 + 播按压音）；
// 松开 → 长按（按压音已播完 pressEnded）立即播松手音；短按 → 剩余时长已知时
// 在按压音结束前 100ms 排定时器重叠起播；时长未知 → pressAudio.onended 兜底。
// 音量跟随 settings.vol；音效组切换（setSoundSet）由 applySoundSet 整体重建 Audio。

// —— 按压/松手音效状态（按当前音效组构造，组切换时整体重建）——
let pressAudio: HTMLAudioElement | null = null; // 按压音（对应 <组名>-1.mp3）
let releaseAudio: HTMLAudioElement | null = null; // 松手音（对应 <组名>-2.mp3；单段组为 null=松手静音）
let pressing = false; // 宠物是否处于按压中（petPressDown/petPressUp 维护）
let pressEnded = false; // 按压音是否已自然播完（onended 置位）
let releasePlayed = false; // 本按压周期内松手音是否已播（防重入）
let releaseTimer: number | null = null; // 短按场景的松手音定时器
/** 音效组单段标记（sound-sets 扫描结果）：true = 只有按压音、松手静音（移植自插件 A v0.3.0） */
const soundSingleById = new Map<string, boolean>();

/**
 * 按当前音效组重建按压/松手 Audio 并预加载（preload=auto）。
 * ?set=<组名> 查询串让不同音效组命中不同缓存条目，切换后无需手动清缓存。
 * 单段组（只有 1.mp3）：只建按压 Audio，松手 Audio 置 null——playRelease 对 null 直接返回（松手静音）。
 * @副作用 替换 pressAudio/releaseAudio；音量设为当前 settings.vol；
 *          构造失败静默降级（无声音，不影响其它功能）
 */
function applySoundSet(): void {
  try {
    pressAudio = new Audio(SOUND_BASE + '/press.mp3?set=' + settings.soundSet);
    pressAudio.preload = 'auto';
    pressAudio.volume = settings.vol;
    if (soundSingleById.get(settings.soundSet) === true) {
      releaseAudio = null; // 单段组：松手静音
    } else {
      releaseAudio = new Audio(SOUND_BASE + '/release.mp3?set=' + settings.soundSet);
      releaseAudio.preload = 'auto';
      releaseAudio.volume = settings.vol;
    }
  } catch {
    /* 音效不可用：静默降级（无声音） */
  }
}

/**
 * 播放按压音效（宠物按下时）。
 * @副作用 取消未决的松手定时器、停掉并复位上一个松手音、清 pressEnded/releasePlayed 旗标、
 *          从头播放按压音；onended 兜底——按压音播完时若用户已松手且松手音未播，立即接播
 */
function playPress(): void {
  if (!pressAudio || !settings.sound) return;
  try {
    if (releaseTimer) {
      clearTimeout(releaseTimer);
      releaseTimer = null;
    }
    if (releaseAudio) {
      releaseAudio.pause();
      releaseAudio.currentTime = 0;
    }
    pressEnded = false;
    releasePlayed = false;
    pressAudio.onended = () => {
      pressEnded = true;
      // 时长未知时的兜底：松手后 Ya1 播完紧接着 Ya2
      if (!pressing && !releasePlayed) playRelease();
    };
    pressAudio.currentTime = 0;
    const p = pressAudio.play();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch {
    /* 自动播放被拦截等：静默 */
  }
}

/**
 * 播放松手音效（一次性）。
 * 前置条件：releaseAudio 已建、音效开关开启、本按压周期内尚未播过（releasePlayed 防重）。
 * @副作用 releasePlayed = true；从头播放松手音
 */
function playRelease(): void {
  if (releasePlayed || !releaseAudio || !settings.sound) return;
  releasePlayed = true;
  try {
    releaseAudio.currentTime = 0;
    const p = releaseAudio.play();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch {
    /* 静默 */
  }
}

/**
 * 宠物按压（pointerdown）：播放按压音效。
 * 入口说明：pet.ts 在 pointerdown 时调用。
 * @副作用 pressing = true；触发 playPress 时序状态机
 */
export function petPressDown(): void {
  pressing = true;
  playPress();
}

/**
 * 宠物松手（pointerup/cancel）：播放松手音效（短按重叠 100ms / 长按立即播，同插件 A）。
 * 入口说明：pet.ts 在 pointerup/pointercancel 时调用。
 * 时序：长按（按压音已播完）→ 立即播松手音；短按 → 剩余时长已知时在按压音结束前
 * 100ms 排定时器重叠起播；时长未知（元数据未加载）→ 依赖 playPress 里 onended 兜底。
 * @副作用 pressing = false；可能排 releaseTimer 或直接触发 playRelease
 */
export function petPressUp(): void {
  pressing = false;
  if (pressEnded) {
    // 长按（或 Ya1 已播完）：立即播 Ya2
    playRelease();
    return;
  }
  // 短按：Ya2 在 Ya1 末尾前 100ms 起播
  let durKnown = false;
  let remainMs = 0;
  try {
    const dur = pressAudio ? pressAudio.duration : 0;
    if (isFinite(dur) && dur > 0) {
      durKnown = true;
      remainMs = (dur - (pressAudio ? pressAudio.currentTime : 0)) * 1000;
    }
  } catch {
    /* 静默 */
  }
  if (durKnown) {
    releaseTimer = window.setTimeout(
      () => {
        releaseTimer = null;
        playRelease();
      },
      Math.max(0, remainMs - 100),
    );
  }
  // 时长未知 → pressAudio.onended 兜底
}

// ============================ 菜单 DOM（移植自插件 A 的汉堡菜单） ============================
// 结构总览（三块，均只建一次、挂在 document.body 上，React 不接管）：
//   1) <style data-plugin-css="dsh-pet/menu"> —— 本模块全部 CSS（menuCss 数组拼接）；
//   2) .dsh-pet-menu      菜单面板：鸣谢按钮 + 大小/音效/音量/间隔/用量 5 行；
//   3) .dsh-pet-credits   鸣谢弹窗；.dsh-pet-apibox API key 更新弹窗（居中模态层）。
// 显隐由「open 态类」驱动（opacity/transform 过渡），开关状态机见 menuOpen/creditsOpen/
// apiOpen 三个旗标与 toggleMenu/closeMenu/openXxx/closeXxx 函数。
// z-index 2147483647：必须压过宠物舞台与宿主页面，否则点击会被下层元素拦截（已知坑）。

const menuCss = [
  // —— 主题与语义色变量（集中管理，开源玩家改这里即可自定义配色；随「提供」下拉切换由 applyProviderTheme 覆盖）——
  ':root{\n  /* 主题主色：按钮底/描边/强调（JS 按提供方品牌色覆盖；默认深蓝兜底） */\n  --dsh-pet-primary:#203170;\n  /* 按钮底：主色混 10% 黑（白字在浅品牌色上对比不足，按钮底单独压深） */\n  --dsh-pet-primary-btn:#1d2c65;\n  /* 主色加深：菜单/弹窗正文文字色（保证浅色品牌下可读） */\n  --dsh-pet-primary-strong:#203170;\n  /* 主色更深：hover/active 按压色 */\n  --dsh-pet-primary-deep:#141f47;\n  /* 错误红：峰值日标注/删除确认（不随主题变化） */\n  --dsh-pet-danger:#e53935;\n  /* 警报洋红：提供方余额查询失败的下拉错误态（不随主题变化） */\n  --dsh-pet-warn:#d6298e;\n  --dsh-pet-warn-strong:#b0266d;\n}',
  // 按钮悬于角色头部右上方：53%+2 按钮宽(52px≈11.3%) → 64.3%；26%−0.6 按钮高(15.6px≈6%) → 20%（默认 462×260 舞台）
  '.dsh-pet-menu-btn{position:absolute;left:64.3%;top:20%;transform:translate(-50%,-50%);width:26px;height:26px;border:none;border-radius:6px;background:color-mix(in srgb,var(--dsh-pet-primary-btn) 85%,transparent);cursor:pointer;pointer-events:auto;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:0;z-index:5;opacity:0;transition:opacity .15s ease}',
  '.dsh-pet-root:hover .dsh-pet-menu-btn{opacity:1}',
  '.dsh-pet-menu-btn span{display:block;width:14px;height:2px;background:#fff;border-radius:1px}',
  '.dsh-pet-menu-btn:hover{background:var(--dsh-pet-primary-btn)}',
  '.dsh-pet-menu{position:fixed;min-width:212px;background:rgba(255,255,255,.92);border:1px solid color-mix(in srgb,var(--dsh-pet-primary) 35%,transparent);border-radius:10px;padding:10px 12px;opacity:0;transform:scale(.92) translateY(-4px);transition:opacity .18s ease,transform .2s cubic-bezier(.34,1.56,.64,1);pointer-events:none;z-index:2147483647;box-shadow:0 6px 18px rgba(0,0,0,.18);color-scheme:light;font-family:inherit}',
  '.dsh-pet-menu.dsh-pet-menu-open{opacity:1;transform:scale(1) translateY(0);pointer-events:auto}',
  '.dsh-pet-menu-row{display:flex;align-items:center;gap:8px;margin:5px 0;color:var(--dsh-pet-primary-strong);font-size:12px;white-space:nowrap}',
  '.dsh-pet-menu-range{flex:1;min-width:0;accent-color:var(--dsh-pet-primary)}',
  '.dsh-pet-anime-btn{height:22px;flex:none;margin-left:4px;border:none;border-radius:6px;background:color-mix(in srgb,var(--dsh-pet-primary-btn) 85%,transparent);color:#fff;font-size:11px;line-height:22px;padding:0 8px;cursor:pointer;transition:background .12s ease}',
  '.dsh-pet-anime-btn:hover{background:var(--dsh-pet-primary-btn)}',
  '.dsh-pet-anime-btn:active{background:var(--dsh-pet-primary-deep)}',
  '.dsh-pet-menu-select{flex:1;min-width:0;border:1px solid color-mix(in srgb,var(--dsh-pet-primary) 40%,transparent);border-radius:6px;background:color-mix(in srgb,var(--dsh-pet-primary) 8%,transparent);color:var(--dsh-pet-primary-strong);font-size:12px;padding:3px 0;cursor:pointer}',
  // 打开音效目录按钮（加宽至 32px 与提供行「API」同宽：两行下拉对齐；蓝底白字、按压变暗、松开恢复）
  '.dsh-pet-sounddir-btn{width:32px;height:22px;flex:none;margin-left:4px;border:none;border-radius:6px;background:color-mix(in srgb,var(--dsh-pet-primary-btn) 85%,transparent);color:#fff;font-size:11px;line-height:22px;text-align:center;cursor:pointer;padding:0;transition:background .12s ease}',
  '.dsh-pet-sounddir-btn:hover{background:var(--dsh-pet-primary-btn)}',
  '.dsh-pet-sounddir-btn:active{background:var(--dsh-pet-primary-deep)}',
  '.dsh-pet-menu-select:hover{background:color-mix(in srgb,var(--dsh-pet-primary) 16%,transparent)}',
  // 用量模式按钮（两个并排互斥）：未激活=略透明白底蓝字；激活=蓝底白字（同鸣谢按钮）
  '.dsh-pet-mode-btn{flex:1;min-width:0;border:1px solid color-mix(in srgb,var(--dsh-pet-primary) 40%,transparent);border-radius:6px;background:rgba(255,255,255,.55);color:var(--dsh-pet-primary-strong);font-size:12px;padding:3px 0;cursor:pointer;text-align:center;transition:background .15s ease,color .15s ease;font-family:inherit}',
  '.dsh-pet-mode-btn:hover{background:color-mix(in srgb,var(--dsh-pet-primary) 12%,transparent)}',
  '.dsh-pet-mode-btn.dsh-pet-mode-active{background:color-mix(in srgb,var(--dsh-pet-primary-btn) 85%,transparent);color:#fff;border-color:color-mix(in srgb,var(--dsh-pet-primary-btn) 85%,transparent)}',
  '.dsh-pet-menu-volpct{width:36px;text-align:right;color:var(--dsh-pet-primary-strong);font-size:12px}',
  // 鸣谢按钮：菜单首行整宽按钮，蓝底白字、文字居中，左缘与「大小」等行左对齐（同内边距）
  '.dsh-pet-credit-btn{display:block;width:100%;margin:2px 0 8px;padding:5px 0;border:none;border-radius:6px;background:color-mix(in srgb,var(--dsh-pet-primary-btn) 85%,transparent);color:#fff;font-size:12px;cursor:pointer;text-align:center;font-family:inherit}',
  '.dsh-pet-credit-btn:hover{background:var(--dsh-pet-primary-btn)}',
  // 鸣谢弹窗：样式与菜单面板一致（白底圆角描边阴影），居中弹出
  '.dsh-pet-credits{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%) scale(.95);min-width:280px;max-width:min(560px,86vw);background:rgba(255,255,255,.95);border:1px solid color-mix(in srgb,var(--dsh-pet-primary) 35%,transparent);border-radius:10px;padding:18px 22px 18px 18px;opacity:0;pointer-events:none;z-index:2147483647;box-shadow:0 6px 18px rgba(0,0,0,.18);color-scheme:light;transition:opacity .18s ease,transform .2s cubic-bezier(.34,1.56,.64,1);color:var(--dsh-pet-primary-strong);font-size:12px;line-height:2;font-family:inherit}',
  '.dsh-pet-credits.dsh-pet-credits-open{opacity:1;pointer-events:auto;transform:translate(-50%,-50%) scale(1)}',
  '.dsh-pet-credits-title{text-align:center;font-size:14px;font-weight:700;margin-bottom:4px}',
  '.dsh-pet-credits-row{text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
  '.dsh-pet-credits-row a{color:var(--dsh-pet-primary-strong);text-decoration:underline;cursor:pointer}',
  '.dsh-pet-credits-row a:hover{color:var(--dsh-pet-primary-deep);text-decoration:none}',
  '.dsh-pet-credits-gap{height:2em}',
  '.dsh-pet-credits-footer{text-align:left;color:color-mix(in srgb,var(--dsh-pet-primary) 72%,transparent);font-size:11px}',
  '.dsh-pet-credits-close{position:absolute;top:6px;right:6px;width:24px;height:24px;border:none;border-radius:6px;background:color-mix(in srgb,var(--dsh-pet-primary-btn) 85%,transparent);color:#fff;font-size:13px;line-height:24px;text-align:center;cursor:pointer;padding:0}',
  '.dsh-pet-credits-close:hover{background:var(--dsh-pet-primary-btn)}',
  // API 更新弹窗（风格同鸣谢弹窗）
  '.dsh-pet-apibox{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%) scale(.95);min-width:300px;max-width:min(520px,86vw);background:rgba(255,255,255,.95);border:1px solid color-mix(in srgb,var(--dsh-pet-primary) 35%,transparent);border-radius:10px;padding:16px 18px;opacity:0;pointer-events:none;z-index:2147483647;box-shadow:0 6px 18px rgba(0,0,0,.18);color-scheme:light;transition:opacity .18s ease,transform .2s cubic-bezier(.34,1.56,.64,1);color:var(--dsh-pet-primary-strong);font-size:12px;line-height:2;font-family:inherit}',
  '.dsh-pet-apibox.dsh-pet-apibox-open{opacity:1;pointer-events:auto;transform:translate(-50%,-50%) scale(1)}',
  '.dsh-pet-api-label{text-align:left;font-size:12px;font-weight:700;margin-bottom:2px}',
  '.dsh-pet-api-input{display:block;width:100%;box-sizing:border-box;border:1px solid color-mix(in srgb,var(--dsh-pet-primary) 40%,transparent);border-radius:6px;padding:4px 8px;font-size:12px;color:var(--dsh-pet-primary-strong);background:#fff;outline:none;font-family:inherit}',
  '.dsh-pet-api-input:focus{border-color:var(--dsh-pet-primary)}',
  '.dsh-pet-api-gap{height:1em}',
  '.dsh-pet-api-btns{display:flex;gap:8px}',
  '.dsh-pet-api-btn{flex:1;min-width:0;border:1px solid color-mix(in srgb,var(--dsh-pet-primary) 40%,transparent);border-radius:6px;background:#fff;color:var(--dsh-pet-primary-strong);font-size:12px;padding:4px 0;cursor:pointer;text-align:center;transition:background .15s ease,color .15s ease;font-family:inherit}',
  '.dsh-pet-api-btn:hover{background:color-mix(in srgb,var(--dsh-pet-primary) 12%,transparent)}',
  // 按压/已保存态：蓝底白字（mousedown 时加，mouseleave 或保存完成关窗后还原）
  '.dsh-pet-api-btn.dsh-pet-api-active{background:color-mix(in srgb,var(--dsh-pet-primary-btn) 85%,transparent);color:#fff;border-color:color-mix(in srgb,var(--dsh-pet-primary-btn) 85%,transparent)}',
  // —— 新增行与弹窗（移植自插件 A v0.3.0）：气泡开关行、数据行（用量记录/资源管理）、提醒行 ——
  '.dsh-pet-menu-check{width:16px;height:16px;flex:none;accent-color:var(--dsh-pet-primary);cursor:pointer}',
  // 气泡行右侧的峰谷样式下拉（与音效下拉同款，占满剩余宽度）
  '.dsh-pet-peak-select{flex:1;min-width:0;border:1px solid color-mix(in srgb,var(--dsh-pet-primary) 40%,transparent);border-radius:6px;background:color-mix(in srgb,var(--dsh-pet-primary) 8%,transparent);color:var(--dsh-pet-primary-strong);font-size:12px;padding:3px 0;cursor:pointer}',
  '.dsh-pet-peak-select:hover{background:color-mix(in srgb,var(--dsh-pet-primary) 16%,transparent)}',
  // 提供行下拉错误态：余额查询失败（缺凭证/网络/自定义路径错误）→ 淡洋红底（用户反馈气泡小字看不清，红色警报更直观）
  '.dsh-pet-peak-select.dsh-pet-provider-err{background:color-mix(in srgb,var(--dsh-pet-warn) 14%,transparent)!important;border-color:color-mix(in srgb,var(--dsh-pet-warn) 60%,transparent)!important;color:var(--dsh-pet-warn-strong)!important}',
  '.dsh-pet-peak-select.dsh-pet-provider-err:hover{background:color-mix(in srgb,var(--dsh-pet-warn) 22%,transparent)!important}',
  // 通用弹窗（用量记录/资源管理/预警与预算）：风格与鸣谢/API 弹窗一致，右上角 X 关闭
  '.dsh-pet-pop{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%) scale(.95);min-width:300px;max-width:min(560px,86vw);max-height:74vh;background:rgba(255,255,255,.95);border:1px solid color-mix(in srgb,var(--dsh-pet-primary) 35%,transparent);border-radius:10px;padding:16px 18px;opacity:0;pointer-events:none;z-index:2147483647;box-shadow:0 6px 18px rgba(0,0,0,.18);color-scheme:light;transition:opacity .18s ease,transform .2s cubic-bezier(.34,1.56,.64,1);color:var(--dsh-pet-primary-strong);font-size:12px;line-height:2;font-family:inherit;overflow-y:auto}',
  '.dsh-pet-pop.dsh-pet-pop-open{opacity:1;pointer-events:auto;transform:translate(-50%,-50%) scale(1)}',
  '.dsh-pet-pop-title{text-align:center;font-size:14px;font-weight:700;margin-bottom:6px}',
  '.dsh-pet-pop-sub{color:color-mix(in srgb,var(--dsh-pet-primary) 72%,transparent);font-size:11px;text-align:center;margin-bottom:8px}',
  // 用量记录列表：日期 + 金额 两列，峰值日红色标注
  '.dsh-pet-pop-list{max-height:46vh;overflow-y:auto;border:1px solid color-mix(in srgb,var(--dsh-pet-primary) 15%,transparent);border-radius:6px;padding:4px 8px}',
  '.dsh-pet-pop-row{display:flex;justify-content:space-between;gap:12px;padding:3px 0;border-bottom:1px dashed color-mix(in srgb,var(--dsh-pet-primary) 15%,transparent);font-variant-numeric:tabular-nums}',
  '.dsh-pet-pop-row:last-child{border-bottom:none}',
  '.dsh-pet-pop-row .dsh-pet-pop-peak{color:var(--dsh-pet-danger);font-weight:700}',
  // 资源管理列表：文件名 + 删除按钮；确认态变红
  '.dsh-pet-res-group{font-weight:700;margin:8px 0 2px}',
  '.dsh-pet-res-item{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:2px 0;border-bottom:1px dashed color-mix(in srgb,var(--dsh-pet-primary) 15%,transparent);word-break:break-all}',
  '.dsh-pet-res-item:last-child{border-bottom:none}',
  '.dsh-pet-res-del{flex:none;height:20px;border:none;border-radius:6px;background:color-mix(in srgb,var(--dsh-pet-primary) 12%,transparent);color:var(--dsh-pet-primary-strong);font-size:11px;line-height:20px;padding:0 8px;cursor:pointer;transition:background .12s ease,color .12s ease}',
  '.dsh-pet-res-del:hover{background:color-mix(in srgb,var(--dsh-pet-primary) 20%,transparent)}',
  '.dsh-pet-res-del.dsh-pet-res-confirm{background:var(--dsh-pet-danger);color:#fff}',
  '.dsh-pet-res-empty{color:color-mix(in srgb,var(--dsh-pet-primary) 55%,transparent);text-align:center;padding:8px 0}',
  // 预警与预算弹窗：开关 + 数值输入行
  '.dsh-pet-alert-row{display:flex;align-items:center;gap:8px;margin:8px 0}',
  '.dsh-pet-alert-num{width:64px;flex:none;border:1px solid color-mix(in srgb,var(--dsh-pet-primary) 40%,transparent);border-radius:6px;padding:3px 6px;font-size:12px;color:var(--dsh-pet-primary-strong);background:#fff;outline:none;text-align:right;font-family:inherit;font-variant-numeric:tabular-nums}',
  '.dsh-pet-alert-num:focus{border-color:var(--dsh-pet-primary)}',
  '.dsh-pet-alert-num:disabled{opacity:.45}',
  '.dsh-pet-alert-hint{color:color-mix(in srgb,var(--dsh-pet-primary) 60%,transparent);font-size:11px;margin:2px 0 8px}',
  // 弹窗底部的「保存」按钮（整宽蓝底白字，同鸣谢按钮）
  // 预警弹窗保存按钮：常态白底蓝边线蓝字；按压/已保存态蓝底白字（与 API 弹窗保存按钮同逻辑）
  '.dsh-pet-save-btn{display:block;width:100%;margin:8px 0 2px;padding:5px 0;border:1px solid color-mix(in srgb,var(--dsh-pet-primary) 40%,transparent);border-radius:6px;background:#fff;color:var(--dsh-pet-primary-strong);font-size:12px;cursor:pointer;text-align:center;font-family:inherit;transition:background .15s ease,color .15s ease}',
  '.dsh-pet-save-btn:hover{background:color-mix(in srgb,var(--dsh-pet-primary) 12%,transparent)}',
  '.dsh-pet-save-btn.dsh-pet-api-active{background:color-mix(in srgb,var(--dsh-pet-primary-btn) 85%,transparent);color:#fff;border-color:color-mix(in srgb,var(--dsh-pet-primary-btn) 85%,transparent)}',
  // 用量记录悬停注释窗：白底主题描边，显示该日期使用过的提供方
  '.dsh-pet-usage-tip{position:fixed;z-index:2147483647;max-width:280px;padding:6px 10px;background:rgba(255,255,255,.97);border:1px solid color-mix(in srgb,var(--dsh-pet-primary) 45%,transparent);border-radius:8px;color:var(--dsh-pet-primary-strong);font-size:12px;line-height:1.6;box-shadow:0 4px 12px rgba(0,0,0,.22);pointer-events:none;font-family:inherit}',
  // 无余额接口厂商的长按钮：中性灰（与自定义主题浅灰 #9AA0AC 区分——无主题偏色、低对比、不可点）
  '.dsh-pet-unsupported-btn{flex:1;min-width:0;border:1px solid rgba(120,120,128,.4);border-radius:6px;background:rgba(120,120,128,.06);color:#9A9AA2;font-size:12px;padding:3px 0;cursor:not-allowed;text-align:center;font-family:inherit}',
].join('\n');

// 提供方选项表（多服务商支持）：id → 显示名；「提供」行下拉与 API 弹窗标题共用。
// id 与双端 host 的模板表键一致；最后一个为「自定义」（OpenAI 兼容网关，需填接口地址）。
const PROVIDER_OPTIONS: Array<[string, string]> = [
  ['deepseek', 'DeepSeek'],
  ['openrouter', 'OpenRouter'],
  ['moonshot', 'Kimi / Moonshot 国内'],
  ['moonshot_intl', 'Kimi / Moonshot 国外'],
  ['stepfun', '阶跃星辰'],
  ['novita', 'Novita AI'],
  ['siliconflow', '硅基流动'],
  ['openai', 'OpenAI'],
  ['anthropic', 'Anthropic Claude'],
  ['gemini', 'Google Gemini'],
  ['grok', 'Grok (xAI)'],
  ['minimax', 'MiniMax'],
  ['qwen', '通义千问'],
  ['custom', '自定义'],
];
/** id → 显示名（API 弹窗标题用） */
const PROVIDER_NAMES = new Map<string, string>(PROVIDER_OPTIONS);

// ============================ 主题色（随「提供」下拉切换） ============================
// 各服务商品牌主色（近似官方色，开源玩家可在此调整）；自定义=浅灰调（与 DeepSeek 蓝紫明确区分）
const PROVIDER_THEMES: Record<string, string> = {
  deepseek: '#4D6BFE', // DeepSeek 蓝紫
  openrouter: '#334155', // OpenRouter 深灰蓝
  moonshot: '#24272E', // Kimi / Moonshot 深黑
  moonshot_intl: '#24272E',
  stepfun: '#2563EB', // 阶跃星辰 蓝
  novita: '#7B3FF2', // Novita 紫
  siliconflow: '#6D28D9', // 硅基流动 紫蓝
  openai: '#10A37F', // OpenAI 绿
  anthropic: '#D97757', // Anthropic 陶土橙
  gemini: '#D96570', // Google Gemini 珊瑚粉（官方渐变尾段；与 DeepSeek 蓝紫拉开区分）
  grok: '#8E1F2F', // Grok 暗酒红（Grok 娘哥特黑金红；与错误红 #e53935 明度区分）
  minimax: '#E89A6B', // MiniMax 蜜桃橘（亮桃，与 Anthropic 暗陶土 #D97757 明度区分）
  qwen: '#4FC3F7', // 通义千问 浅天蓝（与 DeepSeek 蓝紫 #4D6BFE 拉开明度差距）
  custom: '#9AA0AC', // 自定义 浅灰
};

/** 十六进制颜色混合：t 为 0~1 的黑占比（用于从品牌色派生可读文字色与深色） */
function hexMix(base: string, black: string, t: number): string {
  const pa = parseInt(base.slice(1), 16);
  const pb = parseInt(black.slice(1), 16);
  const ch = (shift: number) => {
    const a = (pa >> shift) & 255;
    const b = (pb >> shift) & 255;
    return Math.round(a * (1 - t) + b * t);
  };
  const r = ch(16);
  const g = ch(8);
  const bl = ch(0);
  return '#' + ((1 << 24) | (r << 16) | (g << 8) | bl).toString(16).slice(1);
}

/**
 * 应用主题色：把 :root 的三个主题变量换成该提供方的品牌色系
 * （primary=品牌色；strong=混 45% 黑的文字色；deep=混 68% 黑的 hover/按压色）
 * 语义色（--dsh-pet-danger 错误红 / --dsh-pet-warn 警报洋红）不随主题变化。
 * @param provider 提供方 id（未知 id 回落默认深蓝）
 */
function applyProviderTheme(provider: string): void {
  const base = PROVIDER_THEMES[provider] ?? '#203170';
  const root = document.documentElement;
  root.style.setProperty('--dsh-pet-primary', base);
  root.style.setProperty('--dsh-pet-primary-btn', hexMix(base, '#000000', 0.1)); // 按钮底混 10% 黑
  root.style.setProperty('--dsh-pet-primary-strong', hexMix(base, '#000000', 0.45));
  root.style.setProperty('--dsh-pet-primary-deep', hexMix(base, '#000000', 0.68));
}

// —— DOM 单例引用与开关状态旗标（ensureMenu 只构建一次；旗标是各层状态机的唯一真相源）——
let menuCssInjected = false; // 样式是否已注入 <head>（幂等开关）
let menuBox: HTMLDivElement | null = null; // 菜单面板本体
let menuOpen = false; // 菜单开/关（toggleMenu 翻转，closeMenu 复位）
let scaleInput: HTMLInputElement | null = null; // 行1 大小：range 滑块（0.6–2.5）
let animeBtn: HTMLButtonElement | null = null; // 行1 大小：「自定动作」按钮（打开动画 DIY 文件夹）
let soundSelect: HTMLSelectElement | null = null; // 行2 音效：下拉（refreshSoundSets 动态重建选项）
let volInput: HTMLInputElement | null = null; // 行3 音量：range 滑块（0–1）
let volPct: HTMLSpanElement | null = null; // 行3 音量：右侧百分比文本
let intervalInput: HTMLInputElement | null = null; // 行3.5 间隔：range 滑块（0–90，实际间隔=90−值）
let intervalLabel: HTMLSpanElement | null = null; // 行3.5 间隔：右侧「N秒」文本
let creditsBox: HTMLDivElement | null = null; // 鸣谢弹窗
let creditsOpen = false; // 鸣谢弹窗开/关
let modeLedgerBtn: HTMLButtonElement | null = null; // 行4 用量：「本地记账(推荐)」按钮
let modeTokenBtn: HTMLButtonElement | null = null; // 「提供」行右侧：「API」按钮（切实时令牌模式 + 弹 API 更新窗）
let modeRealtimeBtn: HTMLButtonElement | null = null; // 行4 用量：「实时」按钮（仅切记账方式为 API，不弹窗）
let unsupportedNotice: HTMLButtonElement | null = null; // 行4 用量：无余额接口厂商的灰色不可点长按钮
let dockBtn: HTMLButtonElement | null = null; // 行5 行为：「托盘显示（Win）/ 程序坞显示（Mac）」切换按钮（仅独立版存在）
let topBtn: HTMLButtonElement | null = null; // 行5 行为：「前台显示」切换按钮（仅独立版存在）
/** 独立版行为开关的本页镜像（主进程为权威，打开菜单时经桥同步） */
const behaviorState = { dock: true, foreground: false };
let apiBox: HTMLDivElement | null = null; // API key 更新弹窗
let apiOpen = false; // API 弹窗开/关
let apiInput: HTMLInputElement | null = null; // API 弹窗：密码输入框（已存 key 不回显）
let apiUpdateBtn: HTMLButtonElement | null = null; // API 弹窗：「保存」按钮
let apiLabel: HTMLDivElement | null = null; // API 弹窗：标题（按当前提供方显示）
let apiBaseRow: HTMLDivElement | null = null; // API 弹窗：自定义提供方的接口地址行
let apiBaseInput: HTMLInputElement | null = null; // API 弹窗：接口地址输入框
// —— 新增行与弹窗（移植自插件 A v0.3.0）——
let bubbleToggle: HTMLInputElement | null = null; // 气泡行：全局开关 checkbox
let peakSelect: HTMLSelectElement | null = null; // 气泡行：峰谷文案样式下拉
let usageBtn: HTMLButtonElement | null = null; // 数据行：「用量记录」按钮
let resBtn: HTMLButtonElement | null = null; // 数据行：「资源管理」按钮
let alertBtn: HTMLButtonElement | null = null; // 提醒行：「预警与预算」按钮
let usageBox: HTMLDivElement | null = null; // 用量记录弹窗
let usageOpen = false; // 用量记录弹窗开/关
let usageList: HTMLDivElement | null = null; // 用量记录弹窗：列表容器
let resBox: HTMLDivElement | null = null; // 资源管理弹窗
let resOpen = false; // 资源管理弹窗开/关
let resList: HTMLDivElement | null = null; // 资源管理弹窗：列表容器
let resConfirmTimer: number | null = null; // 资源删除「确认态」复位定时器（3s 自动还原）
let alertBox: HTMLDivElement | null = null; // 预警与预算弹窗
let alertOpen = false; // 预警与预算弹窗开/关
let alertToggle: HTMLInputElement | null = null; // 预警开关 checkbox
let alertNum: HTMLInputElement | null = null; // 预警阈值输入（元）
let budgetToggle: HTMLInputElement | null = null; // 预算开关 checkbox
let budgetNum: HTMLInputElement | null = null; // 预算金额输入（元/日）
let providerSelect: HTMLSelectElement | null = null; // 提供行：服务商下拉（多服务商支持）

/**
 /** 是否有菜单/弹窗处于打开状态。
  * 独立版渲染入口据此强制窗口「可交互」：点击穿透开启时，外部点击会落到下方应用、
  * 页面收不到事件，导致「点菜单外关闭」失效——弹层打开期间必须让点击到达本页面。
  */
export function isOverlayOpen(): boolean {
  return menuOpen || creditsOpen || apiOpen || usageOpen || resOpen || alertOpen;
}

/** 文件夹打开事件监听（pet.ts 注册：用户点「自定动作 / ···」后强唤醒动画文件夹扫描） */
let folderOpenedListener: (() => void) | null = null;
export function setFolderOpenedListener(fn: (() => void) | null): void {
  folderOpenedListener = fn;
}
function notifyFolderOpened(): void {
  if (folderOpenedListener) folderOpenedListener();
}

/**
 * 构建菜单面板（仅由 ensureMenu 调用一次）。
 * DOM 结构（自上而下）：
 *   [鸣谢按钮]（整宽蓝底白字）
 *   行1 大小：  label + range(0.6–2.5, step .1) + number(1–20)
 *   行2 音效：  label + select（选项动态，初始以当前设置组兜底）+ 「···」打开音效目录
 *   行3 音量：  label + range(0–1, step .05) + 百分比文本
 *   行3.5 间隔：label + range(0–90) + 「N秒」文本（滑块值 = 90 − 实际间隔）
 *   行4 用量：  label + [本地记账] [API 实时] 两个互斥按钮（构建完立即同步高亮）
 * @returns 未插入文档的菜单面板元素（ensureMenu 负责挂 body）
 * @副作用 填充本模块全部控件单例引用并绑定各控件事件（scaleInput/volInput/…）
 */
function buildMenu(): HTMLDivElement {
  const box = document.createElement('div');
  box.className = 'dsh-pet-menu';
  const label = (text: string): HTMLSpanElement => {
    const s = document.createElement('span');
    s.textContent = text;
    return s;
  };
  const row = (): HTMLDivElement => {
    const r = document.createElement('div');
    r.className = 'dsh-pet-menu-row';
    return r;
  };
  const opt = (value: string, text: string): HTMLOptionElement => {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = text;
    return o;
  };

  // 首行：鸣谢按钮（整宽、蓝底白字、文字居中；左缘与各行对齐）
  const creditBtn = document.createElement('button');
  creditBtn.type = 'button';
  creditBtn.className = 'dsh-pet-credit-btn';
  creditBtn.textContent = '鸣谢';
  creditBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openCredits();
  });

  // 行1 大小：range 0.6–2.5 + number 1–20（线性映射，同插件 A）
  scaleInput = document.createElement('input');
  scaleInput.type = 'range';
  scaleInput.min = String(MIN_SCALE);
  scaleInput.max = String(MAX_SCALE);
  scaleInput.step = '0.1';
  scaleInput.className = 'dsh-pet-menu-range';
  scaleInput.value = String(settings.scale);
  scaleInput.addEventListener('input', () => setScale(Number(scaleInput?.value)));
  animeBtn = document.createElement('button');
  animeBtn.type = 'button';
  animeBtn.className = 'dsh-pet-anime-btn';
  animeBtn.textContent = '自定动作';
  animeBtn.title = '打开动画文件夹(可替换/添加动画素材)';
  animeBtn.addEventListener('click', () => {
    void fetch('/dsh-pet-7340/open-anime-dir', { method: 'POST' })
      .then(() => notifyFolderOpened()) // 打开文件夹 → 强唤醒动画扫描（15s 高频模式）
      .catch(() => undefined);
  });
  const row1 = row();
  row1.appendChild(label('大小'));
  row1.appendChild(scaleInput);
  row1.appendChild(animeBtn);

  // 行2 音效（选项动态：每次打开菜单时向 host 拉取目录扫描结果并重建；初始以当前设置兜底）
  soundSelect = document.createElement('select');
  soundSelect.className = 'dsh-pet-menu-select';
  soundSelect.appendChild(opt(settings.soundSet, settings.soundSet));
  soundSelect.value = settings.soundSet;
  soundSelect.addEventListener('change', () => {
    const v = soundSelect?.value || settings.soundSet;
    setSoundSet(v);
  });
  // 「···」按钮：打开音效目录（host 在系统文件管理器打开插件自身的 assets/sound）
  const soundDirBtn = document.createElement('button');
  soundDirBtn.type = 'button';
  soundDirBtn.className = 'dsh-pet-sounddir-btn';
  soundDirBtn.textContent = '···';
  soundDirBtn.title = '打开音效文件夹';
  soundDirBtn.addEventListener('click', () => {
    void fetch('/dsh-pet-7340/open-sound-dir', { method: 'POST' })
      .then(() => notifyFolderOpened()) // 打开文件夹 → 同样强唤醒（用户正在整理文件）
      .catch(() => {});
  });
  const row2 = row();
  row2.appendChild(label('音效'));
  row2.appendChild(soundSelect);
  row2.appendChild(soundDirBtn);

  // 行3 音量
  volInput = document.createElement('input');
  volInput.type = 'range';
  volInput.min = '0';
  volInput.max = '1';
  volInput.step = '0.05';
  volInput.className = 'dsh-pet-menu-range';
  volInput.value = String(settings.vol);
  volPct = document.createElement('span');
  volPct.className = 'dsh-pet-menu-volpct';
  volPct.textContent = Math.round(settings.vol * 100) + '%';
  volInput.addEventListener('input', () => setVol(Number(volInput?.value)));
  const row3 = row();
  row3.appendChild(label('音量'));
  row3.appendChild(volInput);
  row3.appendChild(volPct);

  // 「API」按钮（提供行右侧）：切实时令牌模式并弹出 API key 更新窗（先于提供行构建，挂在提供行）
  modeTokenBtn = document.createElement('button');
  modeTokenBtn.type = 'button';
  modeTokenBtn.className = 'dsh-pet-mode-btn';
  modeTokenBtn.textContent = 'API';
  modeTokenBtn.style.flex = '0 0 32px'; // 与音效行「···」同宽：两行下拉对齐
  modeTokenBtn.style.marginLeft = '4px'; // 与「···」按钮同样距：两行下拉等宽
  modeTokenBtn.title = '余额用官方接口查询(已保存API 优先);优先取平台实时用量并换算,无平台令牌时自动回落本地模式';
  modeTokenBtn.addEventListener('click', () => {
    setUsageMode('token');
    openApiPopup(); // 点击 API：弹出 API 更新窗口
  });

  // 行3.5 提供（多服务商支持）：服务商下拉，最底一项为「自定义」
  providerSelect = document.createElement('select');
  providerSelect.className = 'dsh-pet-peak-select';
  providerSelect.title = '选择余额/用量查询的服务商(自定义=OpenAI 兼容网关,需在 API 弹窗填接口地址)';
  for (const [v, text] of PROVIDER_OPTIONS) providerSelect.appendChild(opt(v, text));
  providerSelect.value = settings.provider;
  providerSelect.addEventListener('change', () => setProvider(providerSelect?.value ?? 'deepseek'));
  applyProviderErrorToSelect(); // 构建后补应用：余额查询早于菜单构建时，颜色随 lastProviderError 挂上
  applyProviderTheme(settings.provider); // 菜单构建时按当前提供方应用主题色（含启动恢复）
  const rowProvider = row();
  rowProvider.appendChild(label('提供'));
  rowProvider.appendChild(providerSelect);
  rowProvider.appendChild(modeTokenBtn); // 「API」按钮：挂在提供行下拉右侧（下拉自动缩短让位）

  // 行3.5 间隔：动画链停顿（滑块最左=90s，最右=0s 当前行为；线性、单位秒）
  intervalInput = document.createElement('input');
  intervalInput.type = 'range';
  intervalInput.min = '0';
  intervalInput.max = String(MAX_INTERVAL_SEC);
  intervalInput.step = '1';
  intervalInput.className = 'dsh-pet-menu-range';
  // 滑块值 = 90 − 实际间隔（左端 90s ↔ 右端 0s）
  intervalInput.value = String(MAX_INTERVAL_SEC - settings.intervalSec);
  intervalLabel = document.createElement('span');
  intervalLabel.className = 'dsh-pet-menu-volpct';
  intervalLabel.textContent = settings.intervalSec + '秒';
  intervalInput.addEventListener('input', () => setIntervalSec(Number(intervalInput?.value)));
  const rowInterval = row();
  rowInterval.appendChild(label('间隔'));
  rowInterval.appendChild(intervalInput);
  rowInterval.appendChild(intervalLabel);

  // 行4 记账：三个按钮（本地 / 实时 / 预警与预算）+ 提供行右侧的「API」按钮
  // - 「本地」：切到本地记账模式（余额差值累计今日用量），互斥高亮
  // - 「实时」：仅切换记账方式为 API 实时模式（不打开配置窗口），互斥高亮
  // - 「API」（挂在「提供」行下拉右侧）：切实时令牌模式并弹出 API key 更新窗，互斥高亮
  // - 「预警与预算」：纯设置入口（打开预警与预算弹窗），不参与模式切换与高亮
  modeLedgerBtn = document.createElement('button');
  modeLedgerBtn.type = 'button';
  modeLedgerBtn.className = 'dsh-pet-mode-btn';
  modeLedgerBtn.textContent = '本地';
  modeLedgerBtn.style.flex = '0 0 44px'; // 与「实时」等宽（修窄，让「预警与预算」吃剩余宽度）
  modeLedgerBtn.title = '本地记账:余额差值自动累计今日用量';
  modeLedgerBtn.addEventListener('click', () => {
    setUsageMode('ledger');
    closeApiPopup(); // 切走 API 模式：收起 API 更新弹窗
  });

  modeRealtimeBtn = document.createElement('button');
  modeRealtimeBtn.type = 'button';
  modeRealtimeBtn.className = 'dsh-pet-mode-btn';
  modeRealtimeBtn.textContent = '实时';
  modeRealtimeBtn.style.flex = '0 0 44px'; // 与「本地」等宽
  modeRealtimeBtn.title = '仅切换记账方式为API实时模式(不打开配置窗口)';
  modeRealtimeBtn.addEventListener('click', () => {
    setUsageMode('token'); // 仅切模式：不弹 API 更新窗
  });

  alertBtn = document.createElement('button');
  alertBtn.type = 'button';
  alertBtn.className = 'dsh-pet-mode-btn';
  alertBtn.textContent = '预警与预算';
  alertBtn.style.flex = '1'; // 吃满剩余宽度
  alertBtn.title = '余额低于阈值提醒 / 今日用量超预算提醒';
  alertBtn.addEventListener('click', () => openAlertPopup());

  const row4 = row();
  row4.appendChild(label('记账'));
  row4.appendChild(modeLedgerBtn);
  row4.appendChild(modeRealtimeBtn);
  row4.appendChild(alertBtn);
  // 无余额接口厂商的灰色长按钮（默认隐藏；applyBalanceSupport 切换显隐）
  unsupportedNotice = document.createElement('button');
  unsupportedNotice.type = 'button';
  unsupportedNotice.className = 'dsh-pet-unsupported-btn';
  unsupportedNotice.textContent = '该API不支持此功能';
  unsupportedNotice.disabled = true;
  unsupportedNotice.style.display = 'none';
  row4.appendChild(unsupportedNotice);
  updateModeButtons();

  // 行4.5 气泡（移植自插件 A v0.3.0）：全局开关 checkbox + 峰谷文案样式下拉
  bubbleToggle = document.createElement('input');
  bubbleToggle.type = 'checkbox';
  bubbleToggle.className = 'dsh-pet-menu-check';
  bubbleToggle.checked = settings.bubbleOn;
  bubbleToggle.title = '关闭后余额气泡永不显示(事件触发也压住)';
  bubbleToggle.addEventListener('change', () => setBubbleOn(bubbleToggle?.checked === true));
  peakSelect = document.createElement('select');
  peakSelect.className = 'dsh-pet-peak-select';
  peakSelect.title = '气泡中峰/谷标签的文案风格';
  const PEAK_OPTS: Array<[WidgetSettings['peakMode'], string]> = [
    ['mini', '简洁(峰/谷)'],
    ['default', '高峰时段/空闲时段'],
    ['liangwen', '梁文峰谷'],
    ['qiangqiang', '!?强强?!'],
    ['count', '倒计时'],
  ];
  for (const [v, text] of PEAK_OPTS) peakSelect.appendChild(opt(v, text));
  peakSelect.value = settings.peakMode;
  peakSelect.addEventListener('change', () => setPeakMode(peakSelect?.value as WidgetSettings['peakMode']));
  const rowBubble = row();
  rowBubble.appendChild(label('气泡'));
  rowBubble.appendChild(bubbleToggle);
  rowBubble.appendChild(peakSelect);

  // 行4.6 数据（移植自插件 A v0.3.0）：用量记录 + 资源管理
  usageBtn = document.createElement('button');
  usageBtn.type = 'button';
  usageBtn.className = 'dsh-pet-mode-btn';
  usageBtn.textContent = '用量记录';
  usageBtn.title = '查看最近 30 天每日用量与峰值日';
  usageBtn.addEventListener('click', () => openUsagePopup());
  resBtn = document.createElement('button');
  resBtn.type = 'button';
  resBtn.className = 'dsh-pet-mode-btn';
  resBtn.textContent = '资源管理';
  resBtn.title = '集中查看/删除动画与音效文件(DIY 目录)';
  resBtn.addEventListener('click', () => openResPopup());
  const rowData = row();
  rowData.appendChild(label('数据'));
  rowData.appendChild(usageBtn);
  rowData.appendChild(resBtn);

  // 行5 行为（仅桌面独立版：经 window.petDesktop 桥控制主进程；插件版无桥则整行不渲染）
  let row5: HTMLElement | null = null;
  if (typeof window !== 'undefined' && window.petDesktop) {
    dockBtn = document.createElement('button');
    dockBtn.type = 'button';
    dockBtn.className = 'dsh-pet-mode-btn';
    // 平台自适应文案：Windows = 托盘显示（系统托盘图标），macOS = 程序坞显示（Dock 图标）
    const isWin = window.petDesktop.platform === 'win32';
    dockBtn.textContent = isWin ? '托盘显示' : '程序坞显示';
    dockBtn.title = isWin ? '切换系统托盘图标的显示与隐藏' : '切换程序坞(Dock)图标的显示与隐藏(下次启动应用时生效)';
    dockBtn.addEventListener('click', () => {
      const next = !behaviorState.dock;
      behaviorState.dock = next; // 先更新本页镜像再同步高亮（主进程为权威，这里只是即时反馈）
      window.petDesktop!.setDockVisible(next);
      syncBehaviorButtons();
    });

    topBtn = document.createElement('button');
    topBtn.type = 'button';
    topBtn.className = 'dsh-pet-mode-btn';
    topBtn.textContent = '前台显示';
    topBtn.title = '激活后强制桌宠显示在所有应用最上层(含全屏应用);再次点击取消';
    topBtn.addEventListener('click', () => {
      const next = !behaviorState.foreground;
      behaviorState.foreground = next;
      window.petDesktop!.setForeground(next);
      syncBehaviorButtons();
    });

    row5 = row();
    row5.appendChild(label('行为'));
    row5.appendChild(dockBtn);
    row5.appendChild(topBtn);
    // 异步同步主进程当前状态（app 启动时主进程已初始化，这里仅对齐高亮）
    void window.petDesktop.getState().then((st) => {
      behaviorState.dock = st.dock;
      behaviorState.foreground = st.foreground;
      syncBehaviorButtons();
    });
  }

  box.appendChild(creditBtn);
  box.appendChild(row1); // 大小
  box.appendChild(rowInterval); // 间隔（用户要求置于大小下方、音效上方）
  box.appendChild(row2); // 音效
  box.appendChild(row3); // 音量
  box.appendChild(rowProvider); // 提供（服务商）
  box.appendChild(row4); // 记账
  box.appendChild(rowBubble);
  box.appendChild(rowData);
  if (row5) box.appendChild(row5); // 行为行置于最后（记账下方）
  return box;
}

/**
 * 鸣谢弹窗（样式与菜单面板一致）：标题居中，四行内容左对齐，右上角 X 关闭；
 * 点击弹窗外任意位置（左右键均可）关闭。
 * DOM 结构：[标题] + 若干 .dsh-pet-credits-row（prefix 文本 + <a target=_blank> 超链接）
 *          + 空行 gap + 页脚「Created w. DeepSeek & DeepSeek harness」+ 右上角 X 按钮。
 * @returns 未插入文档的弹窗元素（ensureMenu 负责挂 body）
 * @副作用 赋值 creditsBox 单例引用；X 按钮绑定 closeCredits
 */
function buildCredits(): HTMLDivElement {
  const box = document.createElement('div');
  box.className = 'dsh-pet-credits';

  const title = document.createElement('div');
  title.className = 'dsh-pet-credits-title';
  title.textContent = '特别鸣谢';

  const lines: Array<{ prefix: string; text: string; href?: string }> = [
    { prefix: '形象设计:', text: '@ZipZipPipe (bilibili)', href: 'https://space.bilibili.com/4168597' },
    {
      prefix: '灵感来源:',
      text: '@宇宙之外的浩瀚宇(bilibili)',
      href: 'https://space.bilibili.com/1364176066',
    },
    {
      prefix: '菜单,记账逻辑,音效设定,定价换算:',
      text: '@月匠(bilibili)',
      href: 'https://space.bilibili.com/345797244',
    },
    {
      prefix: 'Safari支持,整合功能,添加支持,完善逻辑,细节调整等:',
      text: 'nanonocturne-altago(github)',
      href: 'https://github.com/nanonocturne-altago/DeepSeek-Pet',
    },
  ];

  box.appendChild(title);
  for (const line of lines) {
    const row = document.createElement('div');
    row.className = 'dsh-pet-credits-row';
    row.appendChild(document.createTextNode(line.prefix));
    if (line.href) {
      const a = document.createElement('a');
      a.href = line.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = line.text;
      row.appendChild(a);
    } else {
      row.appendChild(document.createTextNode(line.text));
    }
    box.appendChild(row);
  }

  // 末尾：空行 + 「Created w. DeepSeek & DeepSeek harness」+ 免责声明小字
  const gap = document.createElement('div');
  gap.className = 'dsh-pet-credits-gap';
  box.appendChild(gap);
  const footer = document.createElement('div');
  footer.className = 'dsh-pet-credits-footer';
  footer.textContent = 'Created w. DeepSeek & DeepSeek harness';
  box.appendChild(footer);
  const disclaimer = document.createElement('div');
  disclaimer.className = 'dsh-pet-credits-footer';
  disclaimer.textContent = '个人分享学习交流,请勿用于任何商业用途';
  box.appendChild(disclaimer);

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'dsh-pet-credits-close';
  close.textContent = 'X';
  close.title = '关闭';
  close.addEventListener('click', closeCredits);
  box.appendChild(close);

  return box;
}

/**
 * 打开鸣谢弹窗：加 .dsh-pet-credits-open 触发 CSS 过渡，置 creditsOpen 旗标。
 * 注意：此时菜单保持打开——鸣谢属于菜单流程，见 ensureMenu 的外部点击判定。
 */
function openCredits(): void {
  if (!creditsBox) return;
  creditsBox.classList.add('dsh-pet-credits-open');
  creditsOpen = true;
}

/**
 * 关闭鸣谢弹窗（X 按钮 / 点击弹窗外触发）：去 open 类、清 creditsOpen 旗标。
 * 仅复位本弹窗状态，不影响菜单面板。
 */
function closeCredits(): void {
  creditsOpen = false;
  creditsBox?.classList.remove('dsh-pet-credits-open');
}

/**
 * API 弹窗（风格同鸣谢弹窗）：输入/保存插件本地保存的 API key；「自定义」提供方额外显示接口地址输入。
 * 布局：1=标题行「{提供方} API：」2=key 输入框 3=接口地址行（仅自定义） 4/5=空行 6=保存按钮。
 * 交互细节：
 *   - 输入框 type=password（已保存的 key 永不回显）；
 *   - 保存：key 必填（自定义提供方接口地址也必填——都自定义了用户自负责任，不做免 key 兜底）；
 *     成功后按钮变「已保存」蓝底；输入变化复位按钮状态。
 * @returns 未插入文档的弹窗元素（ensureMenu 负责挂 body）
 * @副作用 赋值 apiBox/apiInput/apiBaseInput/apiUpdateBtn 单例引用并绑定事件
 */
function buildApiPopup(): HTMLDivElement {
  const box = document.createElement('div');
  box.className = 'dsh-pet-apibox';

  const label = document.createElement('div');
  label.className = 'dsh-pet-api-label';
  box.appendChild(label);
  apiLabel = label; // 标题按当前提供方动态显示（openApiPopup 时同步）

  apiInput = document.createElement('input');
  apiInput.type = 'password';
  apiInput.className = 'dsh-pet-api-input';
  apiInput.placeholder = '输入你的API key';
  apiInput.addEventListener('input', resetApiUpdateBtn);
  box.appendChild(apiInput);

  // 接口地址行（仅「自定义」提供方显示：OpenAI 兼容网关根地址，如 http://127.0.0.1:11434/v1）
  apiBaseRow = document.createElement('div');
  apiBaseRow.style.display = 'none';
  const baseLabel = document.createElement('div');
  baseLabel.className = 'dsh-pet-api-label';
  baseLabel.textContent = '接口地址:';
  apiBaseRow.appendChild(baseLabel);
  apiBaseInput = document.createElement('input');
  apiBaseInput.type = 'text';
  apiBaseInput.className = 'dsh-pet-api-input';
  apiBaseInput.placeholder = 'OpenAI格式(如:http://127.0.0.1:11434/v1)';
  apiBaseInput.addEventListener('input', resetApiUpdateBtn);
  apiBaseRow.appendChild(apiBaseInput);
  box.appendChild(apiBaseRow);

  // 行4/5：两个空行（按钮落在第六行）
  const gap1 = document.createElement('div');
  gap1.className = 'dsh-pet-api-gap';
  box.appendChild(gap1);
  const gap2 = document.createElement('div');
  gap2.className = 'dsh-pet-api-gap';
  box.appendChild(gap2);

  // 行6：保存（唯一按钮）
  const btns = document.createElement('div');
  btns.className = 'dsh-pet-api-btns';

  apiUpdateBtn = document.createElement('button');
  apiUpdateBtn.type = 'button';
  apiUpdateBtn.className = 'dsh-pet-api-btn';
  apiUpdateBtn.textContent = '保存';
  // 按压视觉：mousedown 变蓝底白字；移出未点击则还原
  apiUpdateBtn.addEventListener('mousedown', () => apiUpdateBtn?.classList.add('dsh-pet-api-active'));
  apiUpdateBtn.addEventListener('mouseleave', () => apiUpdateBtn?.classList.remove('dsh-pet-api-active'));
  apiUpdateBtn.addEventListener('click', () => {
    const v = apiInput ? apiInput.value.trim() : '';
    const baseUrl = apiBaseInput ? apiBaseInput.value.trim() : '';
    if (!v) return; // key 必填：无输入不做任何操作
    // 自定义提供方：接口地址也必填（用户自负责任，不做免 key/查不到兜底）
    if (settings.provider === 'custom' && !baseUrl) return;
    void fetch(
      '/dsh-pet-7340/api-key?provider=' + encodeURIComponent(settings.provider), // provider 走 query（host 从 query 解析）
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: v, baseUrl }), // 多服务商：按当前提供方保存
      },
    )
      .then((r) => {
        if (!r.ok) throw new Error('api-key PUT failed');
        // 自定义提供方：接口地址同步进 widget-settings（余额查询拼接用）
        if (settings.provider === 'custom' && baseUrl) {
          settings = { ...settings, customBaseUrl: baseUrl };
          saveSettings({ customBaseUrl: baseUrl });
        }
        // 保存后立即重查余额：提供下拉的错误红底即时消退/变红（无需等周期轮询）
        for (const fn of usageModeHandlers) fn();
        applyBalanceSupport(); // 保存 key 后按当前提供方判定一次记账行按钮形态（幂等）
        // 保存成功：关闭窗口（松开即关；closeApiPopup 内 reset 会把按钮还原常态）
        closeApiPopup();
      })
      .catch(() => {
        // 保存失败：按钮还原常态，窗口保持打开（用户可见报错场景）
        if (apiUpdateBtn) apiUpdateBtn.classList.remove('dsh-pet-api-active');
      });
  });
  btns.appendChild(apiUpdateBtn);

  box.appendChild(btns);

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'dsh-pet-credits-close';
  close.textContent = 'X';
  close.title = '关闭';
  close.addEventListener('click', closeApiPopup);
  box.appendChild(close);

  return box;
}

/**
 * 「保存」按钮复位（输入变化/关闭弹窗时调用）：去高亮类、文案回「保存」。
 * 防止用户修改输入后仍显示上一次的「已保存」误导状态。
 */
function resetApiUpdateBtn(): void {
  if (apiUpdateBtn) {
    apiUpdateBtn.classList.remove('dsh-pet-api-active');
    apiUpdateBtn.textContent = '保存';
  }
}

// ============================ 气泡设置行 setter（移植自插件 A v0.3.0） ============================

/**
 * 气泡全局开关：关闭后余额气泡永不显示（pet.ts 渲染条件据此压制事件触发的临时显示）。
 * @param v 新开关值
 * @副作用 更新内存设置、回填 checkbox、PUT 持久化、广播 bubbleSettingHandlers（pet.ts 重渲染）
 */
function setBubbleOn(v: boolean): void {
  settings = { ...settings, bubbleOn: v };
  if (bubbleToggle) bubbleToggle.checked = v;
  saveSettings({ bubbleOn: v });
  for (const fn of bubbleSettingHandlers) fn();
}

/**
 * 峰谷文案样式切换（气泡中峰/谷标签的风格）。
 * @param v 样式 id（default/liangwen/qiangqiang/count/mini，白名单外回落 mini）
 * @副作用 更新内存设置、回填下拉、PUT 持久化、广播 bubbleSettingHandlers
 */
function setPeakMode(v: string): void {
  const valid: WidgetSettings['peakMode'][] = ['default', 'liangwen', 'qiangqiang', 'count', 'mini'];
  const next: WidgetSettings['peakMode'] = valid.includes(v as WidgetSettings['peakMode'])
    ? (v as WidgetSettings['peakMode'])
    : 'mini';
  settings = { ...settings, peakMode: next };
  if (peakSelect) peakSelect.value = next;
  saveSettings({ peakMode: next });
  for (const fn of bubbleSettingHandlers) fn();
}

/**
 * 切换服务商/提供方（多服务商支持）：余额查询与 API 弹窗随之切换。
 * @param v 提供方 id（如 deepseek/openrouter/custom；未知值回落 deepseek）
 * @副作用 更新内存设置、回填下拉、PUT 持久化、广播 usageModeHandlers（立即刷新余额）
 */
function setProvider(v: string): void {
  const next = /^[a-z0-9_-]{1,32}$/.test(v) ? v : 'deepseek';
  settings = { ...settings, provider: next };
  if (providerSelect) providerSelect.value = next;
  saveSettings({ provider: next });
  applyProviderTheme(next); // 主题色随服务商切换即时生效
  applyBalanceSupport(); // 记账行按钮形态立即切换（PUT 响应回调会再幂等确认一次）
  for (const fn of usageModeHandlers) fn(); // 服务商切换 → 余额气泡立即按新服务商刷新
  // 切到「自定义」：自动打开 API 弹窗引导填接口地址与 key（无需双击宠物）
  if (next === 'custom') openApiPopup();
}

/** 最近一次余额查询的失败原因（providerSelect 未构建时先记住，构建后补应用） */
let lastProviderError: string | null = null;

/**
 * 提供行下拉错误态：余额查询失败（缺凭证/网络/自定义路径错误）→ 下拉框淡洋红底；
 * 查询成功或「无余额接口」（unsupported，气泡显示「—」属正常）→ 恢复默认淡深蓝。
 * 由 pet.ts 的余额拉取统一路径（refreshOnce）调用，与气泡数据同源。
 * @param reason 失败原因（BalanceState.reason）；成功传 null
 */
export function setProviderError(reason: string | null): void {
  const hasErr = reason !== null && reason !== 'unsupported';
  lastProviderError = hasErr ? reason : null;
  if (providerSelect) providerSelect.classList.toggle('dsh-pet-provider-err', hasErr);
}

/**
 * 菜单构建完成后补应用错误态（buildMenu 早于首次余额查询时，
 * lastProviderError 已在 setProviderError 中记忆，此处把颜色挂到新建的下拉上）。
 */
function applyProviderErrorToSelect(): void {
  if (!providerSelect) return;
  providerSelect.classList.toggle('dsh-pet-provider-err', lastProviderError !== null);
}

// ============================ 用量记录弹窗（移植自插件 A v0.3.0 用量记录子界面） ============================
// 数据源：GET /dsh-pet-7340/usage-records（host 从记账账本汇总：今日 + 近 30 天 history + 峰值日）。
// 展示为弹窗列表：今日行 + 历史行（峰值日红字标注），比鲸鱼的菜单内子界面更轻量，
// 不改变现有菜单面板结构（面板高度有限，内嵌子界面会挤压其它行）。

/** 用量记录数据（与 host /usage-records 响应同构；providers 供悬停注释窗显示提供方） */
interface UsageRecordData {
  ok: boolean;
  today: string;
  todayUsage: number;
  todayProviders?: string[];
  history: Array<{ date: string; total: number; providers?: string[] }>;
  maxDay: { date: string; total: number } | null;
}

/**
 * 构建用量记录弹窗（仅由 ensureMenu 调用一次）。
 * DOM 结构：[标题「用量记录」] + [副标题] + [列表容器] + [X 关闭]。
 * @returns 未插入文档的弹窗元素
 * @副作用 赋值 usageBox/usageList 单例引用
 */
function buildUsagePopup(): HTMLDivElement {
  const box = document.createElement('div');
  box.className = 'dsh-pet-pop';
  const title = document.createElement('div');
  title.className = 'dsh-pet-pop-title';
  title.textContent = '用量记录';
  box.appendChild(title);
  const sub = document.createElement('div');
  sub.className = 'dsh-pet-pop-sub';
  sub.textContent = '小鲸鱼记账 · 最近 30 天每日用量(余额差值口径)';
  box.appendChild(sub);
  usageList = document.createElement('div');
  usageList.className = 'dsh-pet-pop-list';
  usageList.textContent = '加载中…';
  box.appendChild(usageList);
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'dsh-pet-credits-close';
  close.textContent = 'X';
  close.title = '关闭';
  close.addEventListener('click', closeUsagePopup);
  box.appendChild(close);
  return box;
}

/** 打开用量记录弹窗：加 open 类、置旗标、拉取最新记录 */
function openUsagePopup(): void {
  if (!usageBox) return;
  usageBox.classList.add('dsh-pet-pop-open');
  usageOpen = true;
  void refreshUsageList();
}

/** 关闭用量记录弹窗 */
function closeUsagePopup(): void {
  usageOpen = false;
  usageBox?.classList.remove('dsh-pet-pop-open');
}

/**
 * 拉取并渲染用量记录列表。
 * 行序：今日（蓝底白字高亮）→ 历史倒序（峰值日金额红字 + 「峰值」标注）。
 * 失败/空数据显示提示行（绝不伪造数字）。
 */
async function refreshUsageList(): Promise<void> {
  if (!usageList) return;
  let data: UsageRecordData | null = null;
  try {
    const r = await fetch('/dsh-pet-7340/usage-records', { cache: 'no-store' });
    if (r.ok) {
      const raw: unknown = await r.json().catch(() => null);
      if (
        raw &&
        typeof raw === 'object' &&
        (raw as { ok?: unknown }).ok === true &&
        typeof (raw as { todayUsage?: unknown }).todayUsage === 'number'
      ) {
        data = raw as UsageRecordData;
      }
    }
  } catch {
    /* 拉取失败：显示错误提示行 */
  }
  usageList.replaceChildren();
  if (!data) {
    const empty = document.createElement('div');
    empty.className = 'dsh-pet-res-empty';
    empty.textContent = '用量记录暂不可用';
    usageList.appendChild(empty);
    return;
  }
  const rows: Array<{ date: string; total: number; isToday: boolean; isMax: boolean; providers: string[] }> = [];
  rows.push({
    date: data.today + '(今天)',
    total: data.todayUsage,
    isToday: true,
    isMax: false,
    providers: Array.isArray(data.todayProviders) ? data.todayProviders : [],
  });
  for (const h of data.history || []) {
    rows.push({
      date: h.date,
      total: Number(h.total) || 0,
      isToday: false,
      isMax: data.maxDay !== null && h.date === data.maxDay.date && data.maxDay.total > 0,
      providers: Array.isArray(h.providers) ? h.providers : [],
    });
  }
  rows.sort((a, b) => (a.isToday ? -1 : b.isToday ? 1 : a.date < b.date ? 1 : -1));
  // 悬停 1.6 秒注释窗（单例复用）：显示该日期使用过的提供方（多提供商全部列出）
  let tipTimer: number | null = null;
  const showUsageTip = (row: HTMLDivElement, providers: string[]): void => {
    const tip = document.createElement('div');
    tip.className = 'dsh-pet-usage-tip';
    const names = providers.map((p) => PROVIDER_NAMES.get(p) ?? p);
    tip.textContent = names.length > 0 ? '提供方: ' + names.join('、') : '提供方: 未记录';
    document.body.appendChild(tip);
    const r = row.getBoundingClientRect();
    const tw = tip.offsetWidth;
    tip.style.left = Math.max(8, Math.min(r.right + 8, window.innerWidth - tw - 8)) + 'px';
    tip.style.top = Math.min(r.top, window.innerHeight - tip.offsetHeight - 8) + 'px';
  };
  const hideUsageTip = (): void => {
    if (tipTimer !== null) {
      window.clearTimeout(tipTimer);
      tipTimer = null;
    }
    document.querySelectorAll('.dsh-pet-usage-tip').forEach((el) => el.remove());
  };
  for (const item of rows) {
    const row = document.createElement('div');
    row.className = 'dsh-pet-pop-row';
    if (item.isToday)
      row.style.cssText =
        'background:color-mix(in srgb,var(--dsh-pet-primary-btn) 85%,transparent);color:#fff;border-radius:6px;padding:3px 8px;margin:2px 0';
    const date = document.createElement('span');
    date.textContent = item.date;
    date.title = '';
    // 悬停整行（日期到金额整条横栏）1.2 秒 → 注释窗显示提供方；移出即取消
    row.addEventListener('mouseenter', () => {
      if (tipTimer !== null) window.clearTimeout(tipTimer);
      tipTimer = window.setTimeout(() => showUsageTip(row, item.providers), 1200);
    });
    row.addEventListener('mouseleave', hideUsageTip);
    row.appendChild(date);
    const total = document.createElement('span');
    if (item.isMax) {
      total.className = 'dsh-pet-pop-peak';
      total.textContent = '¥' + item.total.toFixed(2) + ' 峰值';
    } else {
      total.textContent = '¥' + item.total.toFixed(2);
    }
    row.appendChild(total);
    usageList.appendChild(row);
  }
  if (rows.length <= 1) {
    const empty = document.createElement('div');
    empty.className = 'dsh-pet-res-empty';
    empty.textContent = '暂无历史记录(余额被观测后自动记账)';
    usageList.appendChild(empty);
  }
}

// ============================ 资源管理弹窗（移植自插件 A v0.3.0 资源管理） ============================
// 数据源：GET /dsh-pet-7340/assets-list（host 扫描用户 DIY 动画/音效目录）；
// 删除：DELETE /dsh-pet-7340/asset?kind=anime|sound&folder=<分类>&name=<文件名>（host 严格校验路径）。
// 删除交互：点「删除」→ 按钮变红「确认删除」（3s 自动复位）→ 再点才真正执行，防止误删。
// 动画删除后通知文件夹变化（notifyFolderOpened 强唤醒扫描）；音效删除后 refreshSoundSets 重建下拉。

/** 资源清单条目（与 host /assets-list 响应同构） */
interface AssetItem {
  folder: string;
  name: string;
  size: number;
}

/**
 * 构建资源管理弹窗（仅由 ensureMenu 调用一次）。
 * @returns 未插入文档的弹窗元素
 * @副作用 赋值 resBox/resList 单例引用
 */
function buildResPopup(): HTMLDivElement {
  const box = document.createElement('div');
  box.className = 'dsh-pet-pop';
  const title = document.createElement('div');
  title.className = 'dsh-pet-pop-title';
  title.textContent = '资源管理';
  box.appendChild(title);
  const sub = document.createElement('div');
  sub.className = 'dsh-pet-pop-sub';
  sub.textContent = '集中查看/删除动画与音效文件(删除后无法恢复)';
  box.appendChild(sub);
  resList = document.createElement('div');
  resList.className = 'dsh-pet-pop-list';
  resList.textContent = '加载中…';
  box.appendChild(resList);
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'dsh-pet-credits-close';
  close.textContent = 'X';
  close.title = '关闭';
  close.addEventListener('click', closeResPopup);
  box.appendChild(close);
  return box;
}

/** 打开资源管理弹窗：加 open 类、置旗标、拉取最新清单 */
function openResPopup(): void {
  if (!resBox) return;
  resBox.classList.add('dsh-pet-pop-open');
  resOpen = true;
  void refreshResList();
}

/** 关闭资源管理弹窗（同时复位未执行的「确认删除」态） */
function closeResPopup(): void {
  resOpen = false;
  resBox?.classList.remove('dsh-pet-pop-open');
  if (resConfirmTimer !== null) {
    window.clearTimeout(resConfirmTimer);
    resConfirmTimer = null;
  }
}

/**
 * 拉取并渲染资源清单。
 * 分组：动画（按分类文件夹）→ 音效（文件名列表，含大小）。
 */
async function refreshResList(): Promise<void> {
  if (!resList) return;
  let anime: AssetItem[] = [];
  let sounds: AssetItem[] = [];
  try {
    const r = await fetch('/dsh-pet-7340/assets-list', { cache: 'no-store' });
    if (r.ok) {
      const raw: unknown = await r.json().catch(() => null);
      const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
      anime = Array.isArray(o.anime) ? (o.anime as AssetItem[]) : [];
      sounds = Array.isArray(o.sounds) ? (o.sounds as AssetItem[]) : [];
    }
  } catch {
    /* 拉取失败：显示错误提示 */
  }
  resList.replaceChildren();
  const empty = () => {
    const d = document.createElement('div');
    d.className = 'dsh-pet-res-empty';
    d.textContent = '(无文件)';
    resList?.appendChild(d);
  };
  // 动画组（按文件夹分组显示）
  const animGroup = document.createElement('div');
  animGroup.className = 'dsh-pet-res-group';
  animGroup.textContent = '动画';
  resList.appendChild(animGroup);
  if (!anime.length) empty();
  for (const a of anime) {
    const item = document.createElement('div');
    item.className = 'dsh-pet-res-item';
    const label = document.createElement('span');
    label.textContent = '[' + a.folder + '] ' + a.name;
    label.title = a.name;
    item.appendChild(label);
    item.appendChild(makeResDeleteBtn('anime', a.folder, a.name));
    resList.appendChild(item);
  }
  // 音效组
  const soundGroup = document.createElement('div');
  soundGroup.className = 'dsh-pet-res-group';
  soundGroup.textContent = '音效';
  resList.appendChild(soundGroup);
  if (!sounds.length) empty();
  for (const s of sounds) {
    const item = document.createElement('div');
    item.className = 'dsh-pet-res-item';
    const label = document.createElement('span');
    label.textContent = s.name;
    label.title = s.name;
    item.appendChild(label);
    item.appendChild(makeResDeleteBtn('sound', '', s.name));
    resList.appendChild(item);
  }
}

/**
 * 制造一个「删除 → 确认删除」两段式按钮（防误删）。
 * @param kind anime=动画 / sound=音效（host 路由据此定位目录）
 * @param folder 动画分类文件夹（音效为空串）
 * @param name 文件名（含扩展名；host 严格校验）
 */
function makeResDeleteBtn(kind: 'anime' | 'sound', folder: string, name: string): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'dsh-pet-res-del';
  btn.textContent = '删除';
  btn.addEventListener('click', () => {
    if (btn.textContent !== '确认删除') {
      // 第一次点击：进入确认态（红底），3s 无操作自动复位
      btn.textContent = '确认删除';
      btn.classList.add('dsh-pet-res-confirm');
      if (resConfirmTimer !== null) window.clearTimeout(resConfirmTimer);
      resConfirmTimer = window.setTimeout(() => {
        resConfirmTimer = null;
        btn.textContent = '删除';
        btn.classList.remove('dsh-pet-res-confirm');
      }, 3000);
      return;
    }
    // 第二次点击：真正执行删除
    void performAssetDelete(kind, folder, name, btn);
  });
  return btn;
}

/**
 * 执行删除：DELETE /dsh-pet-7340/asset → 成功后刷新清单 + 联动刷新（动画→文件夹事件、音效→下拉）。
 * 失败静默：按钮回「删除」态，列表下次打开时重新拉取（删除为尽力而为）。
 */
async function performAssetDelete(
  kind: 'anime' | 'sound',
  folder: string,
  name: string,
  btn: HTMLButtonElement,
): Promise<void> {
  btn.textContent = '删除中…';
  const q = new URLSearchParams({ kind, folder, name });
  try {
    const r = await fetch('/dsh-pet-7340/asset?' + q.toString(), { method: 'DELETE' });
    if (r.ok) {
      if (kind === 'anime')
        notifyFolderOpened(); // 动画删除：强唤醒动画扫描（fs.watch 也会推送）
      else void refreshSoundSets(); // 音效删除：重建音效下拉（含当前选中回落）
      void refreshResList();
      return;
    }
  } catch {
    /* 静默 */
  }
  btn.textContent = '删除';
  btn.classList.remove('dsh-pet-res-confirm');
}

// ============================ 预警与预算弹窗（移植自插件 A v0.3.0 余额预警/今日预算） ============================
// 简化设计：鲸鱼的预警/预算附属于每个 API 模型子菜单、文案可模块化编辑；
// 桌宠只有一个服务商，收敛为两行设置——预警阈值（元）+ 预算金额（元/日），
// 触发判定在 host /balance 完成（alerts 字段），气泡按结果显示提醒行。

/**
 * 构建预警与预算弹窗（仅由 ensureMenu 调用一次）。
 * DOM 结构：[标题] + [预警行：checkbox + 阈值输入] + [预算行：checkbox + 金额输入]
 *          + [提示] + [保存按钮] + [X 关闭]。
 * @returns 未插入文档的弹窗元素
 * @副作用 赋值 alertBox/alertToggle/alertNum/budgetToggle/budgetNum 单例引用
 */
function buildAlertPopup(): HTMLDivElement {
  const box = document.createElement('div');
  box.className = 'dsh-pet-pop';
  const title = document.createElement('div');
  title.className = 'dsh-pet-pop-title';
  title.textContent = '预警与预算';
  box.appendChild(title);

  // 预警行：开关 + 阈值
  const alertRow = document.createElement('div');
  alertRow.className = 'dsh-pet-alert-row';
  alertToggle = document.createElement('input');
  alertToggle.type = 'checkbox';
  alertToggle.className = 'dsh-pet-menu-check';
  alertToggle.addEventListener('change', () => {
    if (alertNum) alertNum.disabled = !(alertToggle?.checked ?? false);
  });
  const alertLabel = document.createElement('span');
  alertLabel.textContent = '余额低于';
  alertNum = document.createElement('input');
  alertNum.type = 'number';
  alertNum.min = '0';
  alertNum.step = '0.5';
  alertNum.className = 'dsh-pet-alert-num';
  const alertUnit = document.createElement('span');
  alertUnit.textContent = '元时预警';
  alertRow.appendChild(alertToggle);
  alertRow.appendChild(alertLabel);
  alertRow.appendChild(alertNum);
  alertRow.appendChild(alertUnit);
  box.appendChild(alertRow);

  // 预算行：开关 + 金额
  const budgetRow = document.createElement('div');
  budgetRow.className = 'dsh-pet-alert-row';
  budgetToggle = document.createElement('input');
  budgetToggle.type = 'checkbox';
  budgetToggle.className = 'dsh-pet-menu-check';
  budgetToggle.addEventListener('change', () => {
    if (budgetNum) budgetNum.disabled = !(budgetToggle?.checked ?? false);
  });
  const budgetLabel = document.createElement('span');
  budgetLabel.textContent = '今日已用超过';
  budgetNum = document.createElement('input');
  budgetNum.type = 'number';
  budgetNum.min = '0';
  budgetNum.step = '0.5';
  budgetNum.className = 'dsh-pet-alert-num';
  const budgetUnit = document.createElement('span');
  budgetUnit.textContent = '元时提醒';
  budgetRow.appendChild(budgetToggle);
  budgetRow.appendChild(budgetLabel);
  budgetRow.appendChild(budgetNum);
  budgetRow.appendChild(budgetUnit);
  box.appendChild(budgetRow);

  const hint = document.createElement('div');
  hint.className = 'dsh-pet-alert-hint';
  hint.textContent = '提醒显示在余额气泡里;点「保存」后生效(双击宠物可随时刷新查看)。';
  box.appendChild(hint);

  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'dsh-pet-save-btn';
  save.textContent = '保存';
  // 按压视觉：mousedown 变蓝底白字；移出未点击则还原
  save.addEventListener('mousedown', () => save.classList.add('dsh-pet-api-active'));
  save.addEventListener('mouseleave', () => save.classList.remove('dsh-pet-api-active'));
  save.addEventListener('click', () => {
    const a = alertToggle?.checked === true;
    const b = budgetToggle?.checked === true;
    const at = Number(alertNum?.value);
    const bl = Number(budgetNum?.value);
    saveAlertBudget(
      a,
      Number.isFinite(at) && at > 0 ? Math.round(at * 10) / 10 : settings.alertThreshold,
      b,
      Number.isFinite(bl) && bl > 0 ? Math.round(bl * 10) / 10 : settings.budgetLimit,
    );
    closeAlertPopup(); // 松开即关窗（按压变蓝 → 松开保存并关闭）
  });
  box.appendChild(save);

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'dsh-pet-credits-close';
  close.textContent = 'X';
  close.title = '关闭';
  close.addEventListener('click', closeAlertPopup);
  box.appendChild(close);
  return box;
}

/** 打开预警与预算弹窗：同步当前设置到控件后显示（输入框需要焦点：临时开启窗口可聚焦）。
 * 若预警开关未启用：自动勾选并聚焦阈值输入（仅弹窗内预置状态，点「保存」才真正生效）——
 * 用户从「本地记账」按钮进来就是来填报警余额的，省去手动勾选一步。 */
function openAlertPopup(): void {
  if (!alertBox) return;
  syncAlertControls();
  alertBox.classList.add('dsh-pet-pop-open');
  alertOpen = true;
  // 同 API 弹窗：独立版窗口默认 focusable:false，输入数字需要临时开启焦点
  if (typeof window !== 'undefined' && window.petDesktop) window.petDesktop.setFocusable(true);
  if (alertToggle && !alertToggle.checked) {
    alertToggle.checked = true; // 预勾选：让阈值输入框可直接填写（保存才生效）
    if (alertNum) alertNum.disabled = false;
  }
  window.setTimeout(() => {
    if (alertOpen && alertNum && !alertNum.disabled) alertNum.focus();
  }, 80);
}

/** 关闭预警与预算弹窗（恢复不抢焦点的宠物常态） */
function closeAlertPopup(): void {
  alertOpen = false;
  alertBox?.classList.remove('dsh-pet-pop-open');
  if (typeof window !== 'undefined' && window.petDesktop) window.petDesktop.setFocusable(false);
}

/** 把当前 settings 的预警/预算值回填弹窗控件 */
function syncAlertControls(): void {
  if (alertToggle) alertToggle.checked = settings.alertOn;
  if (alertNum) {
    alertNum.value = String(settings.alertThreshold);
    alertNum.disabled = !settings.alertOn;
  }
  if (budgetToggle) budgetToggle.checked = settings.budgetOn;
  if (budgetNum) {
    budgetNum.value = String(settings.budgetLimit);
    budgetNum.disabled = !settings.budgetOn;
  }
}

/**
 * 保存预警/预算设置（弹窗「保存」按钮）。
 * @副作用 更新内存设置、PUT 持久化、广播 bubbleSettingHandlers（气泡下次刷新带提醒）
 */
function saveAlertBudget(alertOn: boolean, alertThreshold: number, budgetOn: boolean, budgetLimit: number): void {
  settings = { ...settings, alertOn, alertThreshold, budgetOn, budgetLimit };
  saveSettings({ alertOn, alertThreshold, budgetOn, budgetLimit });
  for (const fn of bubbleSettingHandlers) fn();
}

/** 打开 API Key 弹窗（双击刷新发现缺 key 时自动调用，引导用户填写） */
export function openApiPopup(): void {
  if (!apiBox) return;
  // 多服务商：标题/接口地址行/占位提示按当前提供方同步（弹窗只构建一次，打开时刷新内容）
  if (apiLabel) apiLabel.textContent = (PROVIDER_NAMES.get(settings.provider) || 'DeepSeek') + ' API:';
  if (apiBaseRow) apiBaseRow.style.display = settings.provider === 'custom' ? 'block' : 'none';
  if (apiBaseInput) apiBaseInput.value = settings.customBaseUrl;
  // 自定义提供方：key 框提示「Ollama填任意值,不能留空」（本地网关不校验 key，但必填）；
  // 其它厂商保持通用提示
  if (apiInput) apiInput.placeholder = settings.provider === 'custom' ? 'Ollama填任意值,不能留空' : '输入你的API key';
  apiBox.classList.add('dsh-pet-apibox-open');
  apiOpen = true;
  // 输入框需要键盘焦点：宠物窗口默认 focusable:false（不打断用户工作），
  // 打开弹窗时临时开启焦点并聚焦窗口，让输入/粘贴正常可用（关闭时恢复）
  if (typeof window !== 'undefined' && window.petDesktop) window.petDesktop.setFocusable(true);
  // 等弹窗过渡开始后聚焦输入框
  window.setTimeout(() => {
    if (apiOpen && apiInput) apiInput.focus();
  }, 80);
}

/**
 * 关闭 API 弹窗（X / 点击弹窗外 / 切回本地记账模式时调用）：
 * 去 open 类、清 apiOpen 旗标，并复位输入框与「更新」按钮状态，
 * 保证下次打开是全新状态（不回显上次输入）。
 */
function closeApiPopup(): void {
  apiOpen = false;
  apiBox?.classList.remove('dsh-pet-apibox-open');
  // 复位：清空输入与「已保存」状态，下次打开是全新状态
  if (apiInput) apiInput.value = '';
  resetApiUpdateBtn();
  // 恢复不抢焦点的宠物常态
  if (typeof window !== 'undefined' && window.petDesktop) window.petDesktop.setFocusable(false);
}

/**
 * 设置宠物缩放（行1 滑块与数字框共用入口，双向同步）。
 * @param v 目标缩放值（任意数字，内部夹紧到 0.6–2.5 并保留 1 位小数）
 * @副作用 更新内存设置、回填滑块+数字框、PUT 持久化、广播 scaleHandlers（即时生效）
 */
function setScale(v: number): void {
  const next = Math.round(Math.min(MAX_SCALE, Math.max(MIN_SCALE, Number(v))) * 10) / 10;
  settings = { ...settings, scale: next };
  if (scaleInput) scaleInput.value = String(next);
  saveSettings({ scale: next });
  for (const fn of scaleHandlers) fn(next);
}

/**
 * 设置音量（0–1，保留 2 位小数；音量 >0 时联动开启音效开关）。
 * @param v 目标音量（任意数字，内部夹紧到 0–1）
 * @副作用 更新内存设置（含 sound 联动）、回填滑块+百分比文本、
 *          实时更新两个 Audio 的 volume、PUT 持久化
 */
function setVol(v: number): void {
  const next = Math.round(Math.min(1, Math.max(0, Number(v))) * 100) / 100;
  settings = { ...settings, vol: next, sound: next > 0 };
  if (volInput) volInput.value = String(next);
  if (volPct) volPct.textContent = Math.round(next * 100) + '%';
  try {
    if (pressAudio) pressAudio.volume = next;
    if (releaseAudio) releaseAudio.volume = next;
  } catch {
    /* 静默 */
  }
  saveSettings({ vol: next, sound: next > 0 });
}

/**
 * 切换音效组（行2 下拉选择时触发）。
 * @param v 音效组 id（host 目录扫描结果之一）
 * @副作用 更新内存设置、回填下拉、重建按压/松手 Audio（applySoundSet）、PUT 持久化
 */
function setSoundSet(v: string): void {
  settings = { ...settings, soundSet: v };
  if (soundSelect) soundSelect.value = v;
  applySoundSet();
  saveSettings({ soundSet: v });
}

/**
 * 间隔滑块：滑块值 0..90（左端 90s ↔ 右端 0s），实际间隔 = 90 − 滑块值（线性、秒）。
 * @param sliderValue 滑块原始值（0–90，内部夹紧取整）
 * @副作用 更新内存设置、回填滑块+「N秒」文本、PUT 持久化（pet.ts 动画链读取该值）
 */
function setIntervalSec(sliderValue: number): void {
  const clamped = Math.round(Math.min(MAX_INTERVAL_SEC, Math.max(0, Number(sliderValue))));
  const delay = MAX_INTERVAL_SEC - clamped;
  settings = { ...settings, intervalSec: delay };
  if (intervalInput) intervalInput.value = String(clamped);
  if (intervalLabel) intervalLabel.textContent = delay + '秒';
  saveSettings({ intervalSec: delay });
}

/**
 * 用量模式按钮高亮同步（互斥：激活=蓝底白字，未激活=透明白底蓝字）。
 * 纯展示函数：按 settings.usageMode 切换两个按钮的 .dsh-pet-mode-active 类，
 * 不触发持久化/回调（切换动作在 setUsageMode）。
 */
function updateModeButtons(): void {
  if (modeLedgerBtn) modeLedgerBtn.classList.toggle('dsh-pet-mode-active', settings.usageMode === 'ledger');
  // token 模式有两个入口（提供行的「API」与记账行的「实时」）：同步高亮
  if (modeTokenBtn) modeTokenBtn.classList.toggle('dsh-pet-mode-active', settings.usageMode === 'token');
  if (modeRealtimeBtn) modeRealtimeBtn.classList.toggle('dsh-pet-mode-active', settings.usageMode === 'token');
}

/**
 * 记账行按钮形态切换（按 host 回传的 balanceSupported）：
 * - 支持余额查询：显示 [本地][实时][预警与预算]，隐藏灰色长按钮；
 * - 不支持：三按钮全部消失，显示灰色不可点长按钮「该API不支持此功能」，
 *   并强制 usageMode 回落 ledger（token 挂在此厂商下毫无意义，避免状态矛盾）。
 * 纯展示层：不动账本/气泡/预警链路。
 */
function applyBalanceSupport(): void {
  const supported = settings.balanceSupported !== false;
  const three = (b: HTMLButtonElement | null) => {
    if (b) b.style.display = supported ? '' : 'none';
  };
  three(modeLedgerBtn);
  three(modeRealtimeBtn);
  three(alertBtn);
  if (unsupportedNotice) unsupportedNotice.style.display = supported ? 'none' : '';
  if (!supported && settings.usageMode === 'token') setUsageMode('ledger');
}

/**
 * 「行为」行按钮高亮同步（独立版）。
 * 纯展示函数：按 behaviorState 镜像切换 .dsh-pet-mode-active 类；真实状态由主进程持有，
 * 每次打开菜单时经 window.petDesktop.getState() 对齐一次，点击时先调桥再刷新。
 */
function syncBehaviorButtons(): void {
  if (dockBtn) dockBtn.classList.toggle('dsh-pet-mode-active', behaviorState.dock);
  if (topBtn) topBtn.classList.toggle('dsh-pet-mode-active', behaviorState.foreground);
}

/**
 * 切换用量模式（行4 双按钮共用入口）。
 * @param v ledger=本地记账（调用方在切走 API 模式时负责收起 API 弹窗）/ token=API 实时
 * @副作用 更新内存设置、刷新按钮高亮、PUT 持久化、广播 usageModeHandlers（余额刷新）
 */
function setUsageMode(v: 'ledger' | 'token'): void {
  settings = { ...settings, usageMode: v };
  updateModeButtons();
  saveSettings({ usageMode: v });
  for (const fn of usageModeHandlers) fn();
}

/**
 * 面板定位（同插件 A）：打开于按钮上方，右侧锚右下 / 左侧锚左下；上方空间不足时翻转到按钮下方。
 * 细分规则：宠物在屏幕左半边 → 面板左缘对齐按钮左缘（锚左下）；右半边 → 右缘对齐按钮右缘
 * （锚右下）；上方空间不足（宠物贴近屏幕顶部）→ 翻转到按钮下方（锚左上/右上）。
 * @param anchor 汉堡按钮的视口矩形（pet.ts 由 getBoundingClientRect() 提供）
 * @副作用 直接写 menuBox 的 left/right/top/bottom 与 transformOrigin；
 *          面板高度用 offsetHeight（未渲染时兜底 200px）估算翻转空间
 */
function positionMenu(anchor: { left: number; top: number; right: number; bottom: number }): void {
  if (!menuBox) return;
  const vpW = window.innerWidth;
  const vpH = window.innerHeight;
  const onLeft = (anchor.left + anchor.right) / 2 < vpW / 2;
  if (onLeft) {
    menuBox.style.left = anchor.left + 'px';
    menuBox.style.right = 'auto';
  } else {
    menuBox.style.right = vpW - anchor.right + 'px';
    menuBox.style.left = 'auto';
  }
  const menuHeight = menuBox.offsetHeight || 200;
  const spaceAbove = anchor.top;
  if (spaceAbove >= menuHeight + 8) {
    // 上方空间足够：面板底部对齐按钮顶部
    menuBox.style.bottom = vpH - anchor.top + 'px';
    menuBox.style.top = 'auto';
    menuBox.style.transformOrigin = onLeft ? 'bottom left' : 'bottom right';
  } else {
    // 上方空间不足（宠物靠近屏幕顶部）：翻转到按钮下方
    menuBox.style.top = anchor.bottom + 'px';
    menuBox.style.bottom = 'auto';
    menuBox.style.transformOrigin = onLeft ? 'top left' : 'top right';
  }
}

/** 面板内右键关闭菜单的时间戳：右键关闭后同一指针的 contextmenu 会穿透到宠物 hit 层
 * （菜单已 pointer-events:none），toggleMenuFromRightClick 据此吞掉 300ms 内的重开请求 */
let rightClickClosedAt = 0;

/**
 * 右键唤出/关闭菜单（pet.ts handleContextMenu 入口）。
 * 与 toggleMenu 同行为，但会吞掉「面板内右键关闭」后的 contextmenu 穿透重开：
 * 右键打开菜单后，菜单面板可能覆盖指针位置；再次右键命中面板 → 面板关闭菜单，
 * 随后 contextmenu 事件穿透到宠物 → 若直接 toggleMenu 会立刻重开，造成「关不掉」。
 * @param anchor 点击位置矩形（pet.ts 用指针 ±10px 构造）
 */
export function toggleMenuFromRightClick(anchor: { left: number; top: number; right: number; bottom: number }): void {
  if (Date.now() - rightClickClosedAt < 300) return; // 面板右键关闭的穿透：吞掉重开
  toggleMenu(anchor);
}

/**
 * 初始化菜单（幂等）：注入样式、构建面板、加载持久化设置。
 * 每个 PetCard 挂载时调用一次即可。
 * 实现说明：内部用单例判空保证只建一次，重复调用零副作用；
 * 设置数据加载在 loadWidgetSettings（boot 时由 pet.ts 调用），本函数只负责 DOM/样式/监听。
 * 同时注册三个 document 级 pointerdown 监听：
 *   - 菜单外部点击 → closeMenu（点击鸣谢/API 弹窗内部或汉堡按钮不关菜单：弹窗属于
 *     菜单流程，由各自的外部点击监听管理关闭）；
 *   - 鸣谢弹窗外部点击 → closeCredits（pointerdown 覆盖左/右键）；
 *   - API 弹窗外部点击 → closeApiPopup（pointerdown 覆盖左/右键）。
 */
export function ensureMenu(): void {
  if (!menuCssInjected && typeof document !== 'undefined') {
    const tag = document.createElement('style');
    tag.dataset.plugin = 'dsh-pet';
    tag.dataset.pluginCss = 'dsh-pet/menu';
    tag.textContent = menuCss;
    document.head.appendChild(tag);
    menuCssInjected = true;
  }
  if (menuBox === null && typeof document !== 'undefined') {
    menuBox = buildMenu();
    document.body.appendChild(menuBox);
    // 点击面板外部关闭（鸣谢/API/用量记录/资源管理/预警弹窗属于菜单流程：点击弹窗内部不关菜单）；
    // 仅左键（button=0）触发外部关闭——右键交给 contextmenu 的 toggle 流程：
    // 若右键也走这里，会先关菜单、随后 contextmenu 又 toggle 重开，造成「右键关不掉菜单」。
    // 菜单面板内部的右键（button=2）也关闭——右键唤出的菜单可能覆盖指针位置，
    // 再次右键落在面板上时用户意图显然是「再切一下」，与再点宠物/汉堡按钮行为一致。
    document.addEventListener('pointerdown', (e) => {
      if (!menuOpen) return;
      const t = e.target as Node | null;
      if (t && menuBox?.contains(t)) {
        if ((e as PointerEvent).button === 2) {
          rightClickClosedAt = Date.now(); // 记录时间戳：吞掉随后穿透到宠物的 contextmenu 重开
          closeMenu();
        }
        return;
      }
      if ((e as PointerEvent).button !== 0) return; // 右键/中键：不关闭（contextmenu 流程负责 toggle）
      if (
        t &&
        ((t instanceof Element && t.closest('.dsh-pet-menu-btn')) ||
          (creditsBox && creditsBox.contains(t)) ||
          (apiBox && apiBox.contains(t)) ||
          (usageBox && usageBox.contains(t)) ||
          (resBox && resBox.contains(t)) ||
          (alertBox && alertBox.contains(t)))
      ) {
        return;
      }
      closeMenu();
    });
  }
  if (creditsBox === null && typeof document !== 'undefined') {
    creditsBox = buildCredits();
    document.body.appendChild(creditsBox);
    // 点击鸣谢弹窗外任意位置（pointerdown 覆盖左/右键）→ 关闭弹窗
    document.addEventListener('pointerdown', (e) => {
      if (!creditsOpen) return;
      const t = e.target as Node | null;
      if (t && creditsBox && creditsBox.contains(t)) return; // 弹窗内部：保持打开（X 按钮自己处理关闭）
      closeCredits();
    });
  }
  if (apiBox === null && typeof document !== 'undefined') {
    apiBox = buildApiPopup();
    document.body.appendChild(apiBox);
    // 点击 API 弹窗外任意位置（pointerdown 覆盖左/右键）→ 关闭弹窗
    document.addEventListener('pointerdown', (e) => {
      if (!apiOpen) return;
      const t = e.target as Node | null;
      if (t && apiBox && apiBox.contains(t)) return; // 弹窗内部：保持打开（X 按钮自己处理关闭）
      closeApiPopup();
    });
  }
  if (usageBox === null && typeof document !== 'undefined') {
    usageBox = buildUsagePopup();
    document.body.appendChild(usageBox);
    document.addEventListener('pointerdown', (e) => {
      if (!usageOpen) return;
      const t = e.target as Node | null;
      if (t && usageBox && usageBox.contains(t)) return;
      closeUsagePopup();
    });
  }
  if (resBox === null && typeof document !== 'undefined') {
    resBox = buildResPopup();
    document.body.appendChild(resBox);
    document.addEventListener('pointerdown', (e) => {
      if (!resOpen) return;
      const t = e.target as Node | null;
      if (t && resBox && resBox.contains(t)) return;
      closeResPopup();
    });
  }
  if (alertBox === null && typeof document !== 'undefined') {
    alertBox = buildAlertPopup();
    document.body.appendChild(alertBox);
    document.addEventListener('pointerdown', (e) => {
      if (!alertOpen) return;
      const t = e.target as Node | null;
      if (t && alertBox && alertBox.contains(t)) return;
      closeAlertPopup();
    });
  }
}

/**
 * 刷新音效下拉选项：向 host 拉取声音目录的实时扫描结果并重建选项（保留当前选中项）。
 * 触发时机：每次打开菜单（toggleMenu）。GET /dsh-pet-7340/sound-sets（no-store 防缓存）。
 * @副作用 重建 soundSelect 的 <option> 列表；当前选中组仍在列表中则保持选中，
 *          否则回落第一项并同步内存设置 + 重建 Audio（applySoundSet）。
 *          拉取失败/结果为空时静默保留现有选项（初始选项 = 当前设置组兜底）。
 */
export async function refreshSoundSets(): Promise<void> {
  let sets: Array<{ id: string; label: string; single?: boolean }> = [];
  try {
    const r = await fetch('/dsh-pet-7340/sound-sets', { cache: 'no-store' });
    if (r.ok) {
      const raw: unknown = await r.json().catch(() => null);
      const arr =
        raw && typeof raw === 'object' && Array.isArray((raw as { sets?: unknown }).sets)
          ? (raw as { sets: Array<{ id: string; label: string; single?: boolean }> }).sets
          : [];
      sets = arr.filter(
        (s) =>
          s &&
          typeof s.id === 'string' &&
          typeof s.label === 'string' &&
          (s.single === undefined || typeof s.single === 'boolean'),
      );
    }
  } catch {
    /* 拉取失败：保留现有选项 */
  }
  if (!sets.length) return;
  // 更新单段标记表（applySoundSet 据此决定松手 Audio 是否构建：单段组松手静音）
  soundSingleById.clear();
  for (const s of sets) soundSingleById.set(s.id, s.single === true);
  if (!soundSelect) return; // 下拉未构建（启动早期调用）：只更新标记表，等菜单打开再补选项
  const prev = settings.soundSet;
  soundSelect.replaceChildren();
  for (const s of sets) {
    const o = document.createElement('option');
    o.value = s.id;
    o.textContent = s.label;
    soundSelect.appendChild(o);
  }
  // 保持当前选中（若当前设置仍在列表中），否则回落第一项并同步设置；
  // 无论哪种情况都重建 Audio——单段标记表已更新，启动时持久化的单段组在此修正（避免 release 404）
  if (sets.some((s) => s.id === prev)) {
    soundSelect.value = prev;
  } else {
    soundSelect.value = sets[0].id;
    settings = { ...settings, soundSet: sets[0].id };
  }
  applySoundSet();
}

/**
 * 开/关菜单（锚点 = 触发按钮的视口矩形）。
 * 状态机：menuOpen 翻转——打开：先 positionMenu 定位，再加 open 类触发过渡，
 * 并异步刷新音效下拉；关闭：closeMenu（去 open 类 + 清旗标）。
 */
export function toggleMenu(anchor: { left: number; top: number; right: number; bottom: number }): void {
  if (!menuBox) return;
  menuOpen = !menuOpen;
  if (menuOpen) {
    positionMenu(anchor);
    menuBox.classList.add('dsh-pet-menu-open');
    void refreshSoundSets(); // 每次打开菜单：实时扫描音效目录重建列表
  } else {
    closeMenu();
  }
}

/**
 * 关闭菜单（外部点击 / 再次点击汉堡按钮 / 切模式时调用）：去 open 类、清 menuOpen 旗标。
 * 纯 UI 复位：不动子状态（鸣谢/API 弹窗是否打开由各自路径管理）。
 */
export function closeMenu(): void {
  menuOpen = false;
  menuBox?.classList.remove('dsh-pet-menu-open');
}

/**
 * 加载持久化设置（boot 时由 PetMulti 调用；完成后通知已注册的回调）。
 * 流程：GET /dsh-pet-7340/widget-settings（no-store 防缓存）→ 逐字段校验并合并
 *   （类型/范围不合法的字段保留默认值）→ 回填菜单控件 → 更新用量按钮高亮 →
 *   重建音效 Audio（applySoundSet）→ 广播 settingsLoadedHandlers。
 * @returns 加载后的完整设置（同时缓存在模块级 settings）
 * @副作用 覆盖内存设置、刷新菜单控件、触发 settingsLoadedHandlers
 */
export async function loadWidgetSettings(): Promise<WidgetSettings> {
  try {
    const r = await fetch(SETTINGS_URL, { cache: 'no-store' });
    if (r.ok) {
      const raw: Record<string, unknown> = await r.json().catch(() => ({}));
      const next: WidgetSettings = { ...settings };
      if (typeof raw.sound === 'boolean') next.sound = raw.sound;
      const vol = Number(raw.vol);
      if (Number.isFinite(vol) && vol >= 0 && vol <= 1) next.vol = Math.round(vol * 100) / 100;
      if (typeof raw.soundSet === 'string') next.soundSet = raw.soundSet;
      if (raw.usageMode === 'token' || raw.usageMode === 'ledger') next.usageMode = raw.usageMode;
      const scale = Number(raw.scale);
      if (Number.isFinite(scale) && scale >= MIN_SCALE && scale <= MAX_SCALE) next.scale = Math.round(scale * 10) / 10;
      const intervalSec = Number(raw.intervalSec);
      if (Number.isFinite(intervalSec) && intervalSec >= 0 && intervalSec <= MAX_INTERVAL_SEC)
        next.intervalSec = Math.round(intervalSec);
      if (typeof raw.bubbleOn === 'boolean') next.bubbleOn = raw.bubbleOn;
      const peakMode = String(raw.peakMode ?? '');
      if (['default', 'liangwen', 'qiangqiang', 'count', 'mini'].includes(peakMode))
        next.peakMode = peakMode as WidgetSettings['peakMode'];
      if (typeof raw.alertOn === 'boolean') next.alertOn = raw.alertOn;
      const alertThreshold = Number(raw.alertThreshold);
      if (Number.isFinite(alertThreshold) && alertThreshold > 0)
        next.alertThreshold = Math.round(alertThreshold * 10) / 10;
      if (typeof raw.budgetOn === 'boolean') next.budgetOn = raw.budgetOn;
      const budgetLimit = Number(raw.budgetLimit);
      if (Number.isFinite(budgetLimit) && budgetLimit > 0) next.budgetLimit = Math.round(budgetLimit * 10) / 10;
      if (typeof raw.provider === 'string' && /^[a-z0-9_-]{1,32}$/.test(raw.provider)) next.provider = raw.provider;
      if (typeof raw.balanceSupported === 'boolean') next.balanceSupported = raw.balanceSupported;
      if (typeof raw.customBaseUrl === 'string' && raw.customBaseUrl.length <= 256)
        next.customBaseUrl = raw.customBaseUrl.trim();
      settings = next;
    }
  } catch {
    /* 设置拉取失败：回落默认值 */
  }
  // 菜单控件与加载后的设置对齐（面板可能已先按默认值构建）
  if (scaleInput) {
    scaleInput.value = String(settings.scale);
  }
  if (soundSelect) soundSelect.value = settings.soundSet;
  if (volInput) {
    volInput.value = String(settings.vol);
    if (volPct) volPct.textContent = Math.round(settings.vol * 100) + '%';
  }
  if (intervalInput) {
    intervalInput.value = String(MAX_INTERVAL_SEC - settings.intervalSec);
    if (intervalLabel) intervalLabel.textContent = settings.intervalSec + '秒';
  }
  if (bubbleToggle) bubbleToggle.checked = settings.bubbleOn;
  if (peakSelect) peakSelect.value = settings.peakMode;
  if (providerSelect) providerSelect.value = settings.provider;
  updateModeButtons();
  applyBalanceSupport(); // 启动/加载后按 host 判定的余额查询能力切换记账行按钮形态
  // 先填充单段标记表再重建 Audio：启动时持久化的组可能是单段（如「经验球」），
  // 盲建松手 Audio 会 preload 404（破坏控制台 0 错误）
  await refreshSoundSets();
  applySoundSet();
  for (const fn of settingsLoadedHandlers) fn(settings);
  return settings;
}
