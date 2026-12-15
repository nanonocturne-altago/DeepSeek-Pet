/**
 * 独立版本地 HTTP 服务（Electron 主进程内运行，仅监听 127.0.0.1 随机端口）。
 *
 * 职责：为渲染页提供与 DSH 插件宿主完全同构的 /dsh-pet-7340 路由，
 *       宠物客户端代码（pet/menu/balance/config 等）零改动直接复用：
 *   - 静态资源：/index.html、/renderer.js、/thumb（webm 动画）、/font、/pic
 *   - 宠物配置：/config.jsonc（包内默认层）、/config（用户覆盖层 main-config.json）
 *   - 余额与用量：/balance（deepseek 官方 /user/balance + 记账/峰谷计价双模式）、
 *                 /balance/trigger（轻量刷新触发，直接回 ok）
 *   - 挂件设置：/widget-settings（GET/PUT，与插件版同构校验）
 *   - 音效：/sound-sets（目录实时扫描，命名规则 <名称>1/2.mp3）、
 *           /sound/press|release.mp3?set=<名称>
 *   - API key：/api-key（GET 只回 hasKey / PUT 保存 / DELETE 清除，文件 0600）
 *   - 打开音效目录：/open-sound-dir（macOS 用 open、Windows 用 explorer）
 *
 * 数据目录（app.getPath('userData')，即 ~/Library/Application Support/DeepSeekPet）：
 *   widget-settings.json / main-config.json / api-key.json / .dshw-usage.json / sound/
 *   首次启动时把包内两套自带音效（小黄鸭/音效）播种进 sound/ 目录。
 *
 * 凭据解析优先级（只读值，绝不打印）：
 *   插件本地 api-key.json → ~/.dsh/.credentials.yaml（DSH 官方凭据存储，与插件版共用）
 *   → 环境变量 DEEPSEEK_API_KEY。平台令牌（DEEPSEEK_PLATFORM_TOKEN）同理（无则回落记账）。
 *
 * 已知坑：
 *   - 打包后资源位于 app.asar 内，fs 读取由 Electron 自动透传，路径一律用 join(APP_ROOT,...)；
 *   - 音效目录必须用 userData 下的真实目录（asar 内目录无法被 open/explorer 打开）。
 */
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
/**
 * Electron 应用对象（仅主进程内可用；纯 node 测试环境下 require('electron') 返回路径字符串，
 * 此时优雅降级为「非打包/用户目录」行为，保证测试装置可独立运行 server.cjs）
 */
let electronApp = null;
try {
  const electron = require('electron');
  if (electron && typeof electron === 'object' && electron.app) electronApp = electron.app;
} catch {
  electronApp = null;
}
const isPackagedApp = electronApp ? electronApp.isPackaged : false;
/** 应用数据目录（打包后）：~/Library/Application Support/DeepSeek.Pet（main.cjs 已重定向） */
const appUserDataDir = () =>
  electronApp ? electronApp.getPath('userData') : path.join(os.homedir(), '.dsh', 'dsh-pet');
/** 用户数据目录（设置/账本/API Key）：
 * - 打包独立版：Electron userData（main.cjs 已重定向为 DeepSeek.Pet）——与 DSH 插件彻底分离
 * - 纯 node 测试环境：回落 ~/.dsh/dsh-pet（与插件版同源，便于测试装置复用既有数据）
 * 注意：音效与动画目录另见 resolveSoundDir / ANIME_DIR */
const USER_DATA =
  process.env.DSH_PET_USER_DATA ||
  (electronApp ? electronApp.getPath('userData') : path.join(os.homedir(), '.dsh', 'dsh-pet'));

/**
 * 显示器信息提供者（由 main.cjs 注册）：返回主显示器在宠物窗口坐标空间中的矩形。
 * 多屏场景窗口覆盖整个虚拟桌面，客户端据此把「默认角落定位」锚定在主屏上。
 */
let displayInfoProvider = null;
function setDisplayInfoProvider(fn) {
  displayInfoProvider = fn;
}

/** 便携 exe 的真实所在目录：electron-builder 便携包运行时会自解压到 %TEMP%，
 *  process.execPath 指向临时目录；PORTABLE_EXECUTABLE_DIR 才是用户 exe 所在处
 * （解包目录分发/未打包时该变量不存在，回落 execPath 目录） */
const PORTABLE_DIR =
  process.platform === 'win32' && process.env.PORTABLE_EXECUTABLE_DIR
    ? process.env.PORTABLE_EXECUTABLE_DIR
    : path.dirname(process.execPath);

/**
 * 旧插件共享目录（~/.dsh/dsh-pet）→ 新独立目录的数据迁移：
 * 仅复制顶层文件（widget-settings.json / 账本 / api-key.json 等），不覆盖新目录已有文件；
 * 插件版仍使用旧目录（双方自此分家，互不干扰）。
 */
function migrateUserData() {
  const legacy = path.join(os.homedir(), '.dsh', 'dsh-pet');
  if (USER_DATA === legacy || !fs.existsSync(legacy)) return;
  try {
    fs.mkdirSync(USER_DATA, { recursive: true });
    for (const f of fs.readdirSync(legacy)) {
      const sp = path.join(legacy, f);
      const dp = path.join(USER_DATA, f);
      if (fs.statSync(sp).isFile() && !fs.existsSync(dp)) fs.copyFileSync(sp, dp);
    }
  } catch {
    /* 迁移失败不阻塞启动（下次启动会重试） */
  }
}

// ==================== 路径常量 ====================
/** 应用根目录：源码运行时 = 项目根；打包后 = app.asar 内（fs 读取透明） */
const APP_ROOT = path.join(__dirname, '..');
/** 包内资源：动画/字体/图标/默认配置/自带音效 */
const ASSET_DIR = path.join(APP_ROOT, 'assets');
/**
 * 解析 JSONC（支持 // 与 /* 注释；字符串感知，注释标记在字符串内不误伤）
 */
function parseJsonc(text) {
  let out = '';
  let i = 0;
  let inStr = false;
  let inLine = false;
  let inBlock = false;
  while (i < text.length) {
    const ch = text[i];
    const nx = text[i + 1];
    if (inLine) {
      if (ch === '\n') {
        inLine = false;
        out += ch;
      }
      i++;
      continue;
    }
    if (inBlock) {
      if (ch === '*' && nx === '/') {
        inBlock = false;
        i += 2;
      } else i++;
      continue;
    }
    if (inStr) {
      out += ch;
      if (ch === '\\') {
        out += nx;
        i += 2;
        continue;
      }
      if (ch === '"') inStr = false;
      i++;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === '/' && nx === '/') {
      inLine = true;
      i += 2;
      continue;
    }
    if (ch === '/' && nx === '*') {
      inBlock = true;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return JSON.parse(out);
}

/**
 * 用户动画目录（DIY 可维护性）：
 * - macOS 应用：~/Library/Application Support/DeepSeek.Pet/anime
 * - Windows 便携版：exe 同级 motion/
 * - 开发/测试模式：USER_DATA/anime（避免污染真实目录）
 * 首次启动把包内动画按「触发类别」分文件夹播种（idle/turn/moves/clicks/drag/balance + 各分类动作 id），
 * 之后 /thumb 优先从该目录取文件（缺文件回落包内 webm），用户替换/新增文件即可 DIY。
 */
const ANIME_DIR = (() => {
  if (isPackagedApp && process.platform === 'darwin') return path.join(appUserDataDir(), 'anime');
  if (isPackagedApp && process.platform === 'win32') {
    // v0.2.x 之前 Windows 便携版目录叫 motion/，现统一为 anime/（与 macOS 一致）：旧名存在且新名不存在 → 整体改名
    const renameLegacy = (dir) => {
      const legacy = path.join(dir, 'motion');
      const current = path.join(dir, 'anime');
      try {
        if (fs.existsSync(legacy) && !fs.existsSync(current)) fs.renameSync(legacy, current);
      } catch {
        /* 改名失败（如占用）：继续用当前名，不影响启动 */
      }
      return current;
    };
    const candidate = renameLegacy(PORTABLE_DIR);
    try {
      // exe 目录只读时回落用户数据目录（与 sound 目录策略一致）
      fs.mkdirSync(candidate, { recursive: true });
      fs.accessSync(candidate, fs.constants.W_OK);
      return candidate;
    } catch {
      return renameLegacy(appUserDataDir());
    }
  }
  return path.join(USER_DATA, 'anime');
})();

/** 动画名 → 子文件夹 映射（由包内 config.jsonc 的动画分类构建） */
const ANIME_FOLDER_MAP = buildAnimeFolderMap();
function buildAnimeFolderMap() {
  const map = new Map();
  try {
    const raw = fs.readFileSync(path.join(ASSET_DIR, 'config.jsonc'), 'utf8');
    const cfg = parseJsonc(raw);
    const an = (cfg && cfg.animations) || {};
    const put = (list, folder) => {
      for (const n of list || []) map.set(String(n), folder);
    };
    put(an.idle, '待机');
    put(an.turn, '转身');
    put(an.drag, '拖曳');
    put(an.clicks, '点击');
    put(an.events && an.events.balance, '余额');
    put(
      ((an.moves && an.moves.actions) || []).map((a) => a.name),
      '移动',
    );
    for (const cat of an.categories || []) put(cat.actions, String(cat.id));
  } catch (e) {
    console.error('[server] 动画分类映射构建失败（回退全部指向 webm 根）', e);
  }
  return map;
}

/** 提供商 id → 动画子文件夹名（kimi 国内外统一；custom 用中文名；模板外 id 直接用自身，
 *  provider 字段已按 ^[a-z0-9_-]{1,32}$ 校验，文件夹名安全） */
const PROVIDER_FOLDER_NAMES = {
  deepseek: 'deepseek',
  moonshot: 'kimi',
  moonshot_intl: 'kimi',
  custom: '自定义',
};
function providerFolderName(provider) {
  const p = typeof provider === 'string' && provider ? provider : 'deepseek';
  return PROVIDER_FOLDER_NAMES[p] || p;
}

/** 当前提供商的动画根目录（懒初始化：readWidgetSettings 定义于后文，首访时读取；
 *  provider 切换由 PUT /widget-settings 更新） */
let currentAnimeProvider = null;
function animeRoot() {
  if (currentAnimeProvider === null) {
    try {
      currentAnimeProvider = readWidgetSettings().provider || 'deepseek';
    } catch {
      currentAnimeProvider = 'deepseek';
    }
  }
  return path.join(ANIME_DIR, providerFolderName(currentAnimeProvider));
}

/** 建立提供商动画骨架：提供商根目录 + 全部 11 个分类文件夹（空目录；
 *  素材由自定义者放入；文件夹缺文件时回落包内动画，宠物不会空播） */
function ensureProviderSkeleton(root) {
  try {
    fs.mkdirSync(root, { recursive: true });
    for (const folder of ASSET_ANIME_FOLDERS) fs.mkdirSync(path.join(root, folder), { recursive: true });
  } catch (e) {
    console.error('[server] 提供商动画骨架创建失败', e);
  }
}

/** 旧平铺布局 → deepseek/ 子目录迁移（启动时执行；非破坏：目标已存在则文件级合并，同名不覆盖） */
function migrateToProviderLayout() {
  // 旧版英文分类名与现中文分类名都视为「旧平铺布局」的标记
  const legacyNames = [...new Set(ANIME_FOLDER_MAP.values()), 'idle', 'turn', 'drag', 'clicks', 'balance', 'moves'];
  try {
    if (!fs.existsSync(ANIME_DIR)) return;
    const entries = fs.readdirSync(ANIME_DIR, { withFileTypes: true });
    const topCats = entries.filter((e) => e.isDirectory() && legacyNames.includes(e.name));
    if (topCats.length === 0) return; // 根目录无分类文件夹（新布局/新用户）→ 无需迁移
    const root = path.join(ANIME_DIR, providerFolderName('deepseek'));
    fs.mkdirSync(root, { recursive: true });
    for (const e of topCats) {
      const from = path.join(ANIME_DIR, e.name);
      const to = path.join(root, e.name);
      try {
        if (!fs.existsSync(to)) {
          fs.renameSync(from, to);
          continue;
        }
        // 目标分类已存在：文件级合并（只移目标没有的文件，不覆盖用户 DIY）
        for (const f of fs.readdirSync(from)) {
          const fp = path.join(from, f);
          const tp = path.join(to, f);
          try {
            if (fs.statSync(fp).isFile() && !fs.existsSync(tp)) fs.renameSync(fp, tp);
          } catch {
            /* 单个文件移动失败跳过 */
          }
        }
        try {
          if (fs.readdirSync(from).length === 0) fs.rmdirSync(from); // 合并完删空壳
        } catch {
          /* 目录非空（移动失败残留）：保留 */
        }
      } catch (e2) {
        console.error('[server] 动画目录迁入 deepseek 失败', e.name, e2);
      }
    }
  } catch (e) {
    console.error('[server] 提供商布局迁移失败', e);
  }
}

/** 在用户动画目录的所有类别文件夹中定位文件（DIY 自定义名不在配置映射内时使用；目录小、线性扫描足够快） */
function findAnimeFile(name) {
  try {
    const root = animeRoot();
    for (const folder of fs.readdirSync(root)) {
      const p = path.join(root, folder, name);
      if (fs.existsSync(p)) return p;
    }
  } catch {
    /* 目录不存在 */
  }
  return null;
}

/**
 * 旧版英文文件夹 → 新中文名迁移（在播种前执行）：
 * 老用户已播种过英文目录，直接改代码会导致重新播种一份中文副本（旧目录残留、空间双倍）。
 * 迁移规则：旧目录存在且新目录不存在 → 整体改名（保留用户 DIY 增删的文件）。
 */
const ANIME_FOLDER_RENAME = [
  ['idle', '待机'],
  ['turn', '转身'],
  ['drag', '拖曳'],
  ['clicks', '点击'],
  ['balance', '余额'],
  ['moves', '移动'],
];
function migrateAnimeFolders() {
  // 旧英文分类名只会来自「旧平铺布局迁移」——在 deepseek 根与当前提供商根内执行（重名去重后最多两轮）
  const roots = [...new Set([path.join(ANIME_DIR, providerFolderName('deepseek')), animeRoot()])];
  for (const root of roots) {
    for (const [oldName, newName] of ANIME_FOLDER_RENAME) {
      const oldPath = path.join(root, oldName);
      const newPath = path.join(root, newName);
      try {
        if (fs.existsSync(oldPath) && !fs.existsSync(newPath)) fs.renameSync(oldPath, newPath);
      } catch (e) {
        console.error('[server] 动画目录迁移失败', oldName, '→', newName, e);
      }
    }
  }
}

function seedAnimeDirs() {
  // 包内素材 = DeepSeek娘，只播种到 deepseek 提供商根（其余提供商由用户自行放素材）
  const root = path.join(ANIME_DIR, providerFolderName('deepseek'));
  try {
    for (const [name, folder] of ANIME_FOLDER_MAP) {
      const dest = path.join(root, folder, name + '.webm');
      if (fs.existsSync(dest)) continue;
      const src = path.join(ASSET_DIR, 'webm', name + '.webm');
      if (!fs.existsSync(src)) continue;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
    }
  } catch (e) {
    console.error('[server] 动画播种失败', e);
  }
}
/** 用户覆盖配置（对应插件版的 $DSH_HOME/dsh-pet/main-config.json） */
const USER_CONFIG_PATH = path.join(USER_DATA, 'main-config.json');
/** 挂件设置（大小/音效/音量/间隔/用量模式） */
const WIDGET_SETTINGS_PATH = path.join(USER_DATA, 'widget-settings.json');
/** 插件本地 API key（API 弹窗保存，0600 权限） */
const API_KEY_PATH = path.join(USER_DATA, 'api-key.json');
/** 记账账本（余额差值累计今日已用） */
const LEDGER_PATH = path.join(USER_DATA, '.dshw-usage.json');
/**
 * 用户音效目录（可写、可被系统文件管理器打开）：
 * - Windows 便携版：exe 同级的 sound/ 文件夹——相对 exe 定位，用户一眼可见（不可写时回落用户数据目录）；
 * - macOS 应用：标准应用数据目录 app.getPath('userData')/sound（~/Library/Application Support/DeepSeekPet/sound），
 *   不再使用与插件版共享的 ~/.dsh/dsh-pet；经菜单「···」按钮一键打开；
 * - 开发模式：与插件版共享的 USER_DATA/sound（不污染真实应用数据）。
 */
function resolveSoundDir() {
  if (!isPackagedApp) return path.join(USER_DATA, 'sound'); // 开发模式
  if (process.platform === 'win32') {
    const candidate = path.join(PORTABLE_DIR, 'sound');
    try {
      fs.mkdirSync(candidate, { recursive: true });
      fs.accessSync(candidate, fs.constants.W_OK);
      return candidate; // exe 同目录可写 → 就用它（便携包场景 PORTABLE_DIR 才是真实 exe 所在）
    } catch {
      /* exe 目录只读（如被放在受保护位置）→ 回落到用户数据目录 */
    }
    return path.join(appUserDataDir(), 'sound');
  }
  if (process.platform === 'darwin') return path.join(appUserDataDir(), 'sound');
  return path.join(USER_DATA, 'sound');
}
const SOUND_DIR = resolveSoundDir();
/** 旧音效目录（历史版本曾使用与插件版共享的 ~/.dsh/dsh-pet/sound），首次迁移来源 */
const LEGACY_SOUND_DIR = path.join(USER_DATA, 'sound');
/** DSH 官方凭据存储（与插件版共用，仅读取） */
const DSH_CREDENTIALS_PATH = path.join(os.homedir(), '.dsh', '.credentials.yaml');

/** 挂件设置默认值（与插件版 host 一致；bubbleOn/peakMode/alertXxx/budgetXxx 移植自插件 A v0.3.0） */
const DEFAULT_WIDGET_SETTINGS = {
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
/** 峰谷样式白名单（非法值回落 mini，与 client 端一致） */
const PEAK_MODES = ['default', 'liangwen', 'qiangqiang', 'count', 'mini'];
/** 旧音效组名 → 新命名规则（<名称>1/2.mp3）的迁移映射（与插件版一致） */
const LEGACY_SOUND_MAP = { duck: '小黄鸭', fx1: '音效' };

/**
 * 提供方余额模板（多服务商支持，移植自插件 A v0.3.0 API_TEMPLATES 精简版）。
 * balance = null 表示该厂商无公开余额接口（气泡显示「—」，今日已用无法记账）；
 * json 路径支持 a.b[0].c 数组下标；scale 为取值后的乘数（如 Novita 美分→元）；
 * keyRef = 回落 DSH 凭据存储/环境变量时的凭据名（'' = 无需 key，如本地模型）。
 */
const PROVIDER_TEMPLATES = {
  deepseek: {
    name: 'DeepSeek',
    currency: 'CNY',
    keyRef: 'DEEPSEEK_API_KEY',
    balance: {
      url: 'https://api.deepseek.com/user/balance',
      json: {
        remaining: 'balance_infos[0].total_balance',
        granted: 'balance_infos[0].granted_balance',
        toppedUp: 'balance_infos[0].topped_up_balance',
      },
    },
  },
  openrouter: {
    name: 'OpenRouter',
    currency: 'USD',
    keyRef: 'OPENROUTER_API_KEY',
    balance: { url: 'https://openrouter.ai/api/v1/credits', json: { remaining: 'data.total_credits' } },
  },
  moonshot: {
    name: 'Kimi / Moonshot',
    currency: 'CNY',
    keyRef: 'MOONSHOT_API_KEY',
    balance: { url: 'https://api.moonshot.cn/v1/users/me/balance', json: { remaining: 'data.available_balance' } },
  },
  moonshot_intl: {
    name: 'Kimi / Moonshot 国际',
    currency: 'USD',
    keyRef: 'MOONSHOT_INTL_API_KEY',
    balance: { url: 'https://api.moonshot.ai/v1/users/me/balance', json: { remaining: 'data.available_balance' } },
  },
  stepfun: {
    name: '阶跃星辰',
    currency: 'CNY',
    keyRef: 'STEPFUN_API_KEY',
    balance: { url: 'https://api.stepfun.com/v1/accounts', json: { remaining: 'balance' } },
  },
  novita: {
    name: 'Novita AI',
    currency: 'USD',
    keyRef: 'NOVITA_API_KEY',
    balance: { url: 'https://api.novita.ai/v3/user/balance', json: { remaining: 'availableBalance', scale: 0.0001 } },
  },
  // —— 无公开余额接口的常用厂商：余额「—」，key 仅作保存（无接口可查）——
  siliconflow: { name: '硅基流动', currency: 'CNY', keyRef: 'SILICONFLOW_API_KEY', balance: null },
  openai: { name: 'OpenAI', currency: 'USD', keyRef: 'OPENAI_API_KEY', balance: null },
  anthropic: { name: 'Anthropic Claude', currency: 'USD', keyRef: 'ANTHROPIC_API_KEY', balance: null },
  gemini: { name: 'Google Gemini', currency: 'USD', keyRef: 'GEMINI_API_KEY', balance: null },
  grok: { name: 'Grok (xAI)', currency: 'USD', keyRef: 'GROK_API_KEY', balance: null },
  minimax: { name: 'MiniMax', currency: 'CNY', keyRef: 'MINIMAX_API_KEY', balance: null },
  qwen: { name: '通义千问', currency: 'CNY', keyRef: 'QWEN_API_KEY', balance: null },
  // —— 自定义：OpenAI 兼容中转站（OneAPI/New API 经典账单接口）——
  // 用户自负责任：接口地址与 key 都由弹窗填写（缺 key/查不到账单接口时如实报错，不做兜底）。
  custom: {
    name: '自定义',
    currency: 'CNY',
    keyRef: 'CUSTOM_API_KEY',
    balance: {
      url: '{base}/dashboard/billing/subscription',
      json: { remaining: 'hard_limit_usd' },
      customBase: true,
    },
  },
};

// ==================== 工具函数 ====================

/** 音效名称合法性：拒绝路径分隔符 / Windows 保留符 / 控制字符，防路径穿越 */
function isValidSoundName(name) {
  // eslint-disable-next-line no-control-regex
  return name.length > 0 && name.length <= 32 && !/[\\/:*?"<>|\u0000-\u001f]/.test(name);
}

/** 旧组名迁移：duck→小黄鸭、fx1→音效；其余原样（若合法） */
function normalizeSoundSet(name) {
  if (typeof name !== 'string') return DEFAULT_WIDGET_SETTINGS.soundSet;
  if (LEGACY_SOUND_MAP[name]) return LEGACY_SOUND_MAP[name];
  return isValidSoundName(name) ? name : DEFAULT_WIDGET_SETTINGS.soundSet;
}

/** 读取挂件设置文件；缺失/损坏 → 默认值（逐字段软校验，与插件版同构） */
function readWidgetSettings() {
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(WIDGET_SETTINGS_PATH, 'utf8'));
  } catch {
    /* 不存在/损坏 → 默认 */
  }
  const out = { ...DEFAULT_WIDGET_SETTINGS };
  if (typeof raw.sound === 'boolean') out.sound = raw.sound;
  if (typeof raw.vol === 'number' && isFinite(raw.vol)) out.vol = Math.min(1, Math.max(0, raw.vol));
  if (typeof raw.soundSet === 'string') out.soundSet = normalizeSoundSet(raw.soundSet);
  if (raw.usageMode === 'token' || raw.usageMode === 'ledger') out.usageMode = raw.usageMode;
  const scale = Number(raw.scale);
  if (isFinite(scale)) out.scale = Math.min(2.5, Math.max(0.6, scale));
  const interval = Number(raw.intervalSec);
  if (isFinite(interval)) out.intervalSec = Math.min(90, Math.max(0, interval));
  if (typeof raw.bubbleOn === 'boolean') out.bubbleOn = raw.bubbleOn;
  if (typeof raw.peakMode === 'string' && PEAK_MODES.includes(raw.peakMode)) out.peakMode = raw.peakMode;
  if (typeof raw.alertOn === 'boolean') out.alertOn = raw.alertOn;
  const alertThreshold = Number(raw.alertThreshold);
  if (isFinite(alertThreshold))
    out.alertThreshold = Math.min(100000, Math.max(0.1, Math.round(alertThreshold * 10) / 10));
  if (typeof raw.budgetOn === 'boolean') out.budgetOn = raw.budgetOn;
  const budgetLimit = Number(raw.budgetLimit);
  if (isFinite(budgetLimit)) out.budgetLimit = Math.min(100000, Math.max(0.1, Math.round(budgetLimit * 10) / 10));
  if (typeof raw.provider === 'string' && /^[a-z0-9_-]{1,32}$/.test(raw.provider)) out.provider = raw.provider;
  if (typeof raw.customBaseUrl === 'string' && raw.customBaseUrl.length <= 256)
    out.customBaseUrl = raw.customBaseUrl.trim();
  return out;
}

/** 合并写回挂件设置（只接受白名单字段，未知字段丢弃） */
function writeWidgetSettings(patch) {
  const cur = readWidgetSettings();
  const merged = { ...cur };
  if (typeof patch.sound === 'boolean') merged.sound = patch.sound;
  if (typeof patch.vol === 'number' && isFinite(patch.vol)) merged.vol = Math.min(1, Math.max(0, patch.vol));
  if (typeof patch.soundSet === 'string') merged.soundSet = normalizeSoundSet(patch.soundSet);
  if (patch.usageMode === 'token' || patch.usageMode === 'ledger') merged.usageMode = patch.usageMode;
  const scale = Number(patch.scale);
  if (isFinite(scale)) merged.scale = Math.min(2.5, Math.max(0.6, scale));
  const interval = Number(patch.intervalSec);
  if (isFinite(interval)) merged.intervalSec = Math.min(90, Math.max(0, interval));
  if (typeof patch.bubbleOn === 'boolean') merged.bubbleOn = patch.bubbleOn;
  if (typeof patch.peakMode === 'string' && PEAK_MODES.includes(patch.peakMode)) merged.peakMode = patch.peakMode;
  if (typeof patch.alertOn === 'boolean') merged.alertOn = patch.alertOn;
  const alertThreshold = Number(patch.alertThreshold);
  if (isFinite(alertThreshold))
    merged.alertThreshold = Math.min(100000, Math.max(0.1, Math.round(alertThreshold * 10) / 10));
  if (typeof patch.budgetOn === 'boolean') merged.budgetOn = patch.budgetOn;
  const budgetLimit = Number(patch.budgetLimit);
  if (isFinite(budgetLimit)) merged.budgetLimit = Math.min(100000, Math.max(0.1, Math.round(budgetLimit * 10) / 10));
  if (typeof patch.provider === 'string' && /^[a-z0-9_-]{1,32}$/.test(patch.provider)) merged.provider = patch.provider;
  if (typeof patch.customBaseUrl === 'string' && patch.customBaseUrl.length <= 256)
    merged.customBaseUrl = patch.customBaseUrl.trim();
  fs.mkdirSync(USER_DATA, { recursive: true });
  fs.writeFileSync(WIDGET_SETTINGS_PATH, JSON.stringify(merged, null, 2), 'utf8');
  return merged;
}

/**
 * 读取全部提供方 key 表（api-key.json 多服务商格式 { keys: { <provider>: key } }）。
 * 旧格式 { key }（单 DeepSeek）读取时兼容迁移为 keys.deepseek（不写盘，首次保存时落新格式）。
 */
function readApiKeyMap() {
  try {
    const parsed = JSON.parse(fs.readFileSync(API_KEY_PATH, 'utf8'));
    if (parsed && typeof parsed === 'object') {
      if (parsed.keys && typeof parsed.keys === 'object') return parsed.keys;
      if (typeof parsed.key === 'string' && parsed.key.length > 0) return { deepseek: parsed.key };
    }
  } catch {
    /* 不存在/损坏 → 空表 */
  }
  return {};
}

/** 读取某个提供方的本地 key；不存在/为空 → null */
function readApiKey(provider) {
  const map = readApiKeyMap();
  const k = map[provider || 'deepseek'];
  return typeof k === 'string' && k.length > 0 ? k : null;
}

/** 写入某个提供方的 key（多服务商格式落盘，0600） */
function writeApiKey(provider, key) {
  const map = readApiKeyMap();
  map[provider] = key;
  fs.mkdirSync(USER_DATA, { recursive: true });
  fs.writeFileSync(API_KEY_PATH, JSON.stringify({ keys: map }), { mode: 0o600 });
}

/** 从 DSH 官方凭据存储读一个凭据（极简 YAML 正则解析；只读不写、不打印值） */
function readCredential(name) {
  try {
    const text = fs.readFileSync(DSH_CREDENTIALS_PATH, 'utf8');
    const m = text.match(new RegExp('^\\s*' + name + '\\s*:\\s*["\']?([^"\'\\n]+)', 'm'));
    if (m) {
      const v = m[1].trim();
      if (v.length > 0) return v;
    }
  } catch {
    /* 无凭据文件 → 环境变量兜底 */
  }
  return process.env[name] || undefined;
}

/**
 * 解析某提供方的 key：插件本地 api-key.json（按提供方）优先，
 * 其次回落该厂商在 DSH 凭据存储/环境变量的凭据（keyRef），最后 undefined。
 */
function resolveApiKey(provider) {
  const local = readApiKey(provider);
  if (local) return local;
  const tpl = PROVIDER_TEMPLATES[provider];
  if (tpl && tpl.keyRef) return readCredential(tpl.keyRef);
  return undefined;
}

// ==================== 记账 / 峰谷计价（忠实移植自插件版 src/host/usage.ts） ====================

/** 今日日期键（YYYY-MM-DD，宿主本地时区） */
function todayKey() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

/** 读取账本；缺失/损坏 → 新建空账本 */
function readLedger() {
  try {
    const parsed = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8'));
    if (parsed && typeof parsed === 'object' && typeof parsed.date === 'string') return parsed;
  } catch {
    /* 重建 */
  }
  return { date: todayKey(), lastBalance: null, todayUsage: 0, history: {} };
}

/** 落盘账本；失败静默（记账尽力而为，绝不阻断余额链路） */
function writeLedger(led) {
  try {
    fs.writeFileSync(LEDGER_PATH, JSON.stringify(led), 'utf8');
  } catch {
    /* 跳过 */
  }
}

/**
 * 记账模式：余额下降差值累计当天用量（充值不扣减；跨天归档最近 30 天）。
 * @param {number} currentBalance 本次观测到的余额（元）
 * @param {string} [provider] 本次观测使用的提供方 id（用量记录悬停提示用）
 * @returns 当天累计用量（元）
 */
function recordLedgerUsage(currentBalance, provider) {
  const t = todayKey();
  const led = readLedger();
  const noteProvider = (list, p) => {
    const arr = Array.isArray(list) ? list : [];
    if (p && arr.indexOf(p) === -1) arr.push(p);
    return arr;
  };
  if (led.date !== t) {
    // 跨天：旧账当天用量与提供方一并归档，再重置
    if (led.date && typeof led.todayUsage === 'number') {
      led.history = led.history || {};
      led.history[led.date] = led.todayUsage;
      led.historyProviders = led.historyProviders || {};
      led.historyProviders[led.date] = Array.isArray(led.todayProviders) ? led.todayProviders.slice() : [];
    }
    led.date = t;
    led.lastBalance = currentBalance;
    led.todayUsage = 0;
    led.todayProviders = [];
  } else {
    const prev = typeof led.lastBalance === 'number' ? led.lastBalance : currentBalance;
    if (currentBalance < prev)
      led.todayUsage = (typeof led.todayUsage === 'number' ? led.todayUsage : 0) + (prev - currentBalance);
    led.lastBalance = currentBalance;
  }
  // 本次观测的提供方记入当天列表（余额上升也记录：换厂商重查也算用过）
  led.todayProviders = noteProvider(led.todayProviders, provider);
  const keys = Object.keys(led.history || {}).sort();
  while (keys.length > 30) {
    const k = keys.shift();
    if (k !== undefined) {
      delete led.history[k];
      if (led.historyProviders) delete led.historyProviders[k];
    }
  }
  writeLedger(led);
  return typeof led.todayUsage === 'number' ? led.todayUsage : 0;
}

/** 高峰时段（北京时间小时区间，半开 [start, end)） */
const PEAK_HOURS = [
  [9, 12],
  [14, 18],
];
/** 每百万 token 单价：[[空闲价, 高峰价]...]；hit=缓存命中输入 / miss=缓存未命中输入 / out=输出 */
const BASE_PRICE = { hit: [0.05, 0.1], miss: [1.5, 3.0], out: [4.5, 9.0] };

/** bucket 时间戳（epoch 秒）→ 是否高峰（北京时间） */
function isPeakTime(timeSec) {
  if (!isFinite(Number(timeSec))) return false;
  const hour = new Date(Number(timeSec) * 1000 + 8 * 3600 * 1000).getUTCHours();
  return PEAK_HOURS.some(([s, e]) => hour >= s && hour < e);
}

/**
 * 实时·令牌模式：平台用量接口返回 token 分桶，按峰谷定价换算今日金额。
 * @returns { amount, tokens }；失败/无数据返回 null（上层回落记账模式）
 */
async function fetchTokenUsage(token) {
  try {
    const now = new Date();
    const tz = -now.getTimezoneOffset() * 60;
    const start = Math.floor(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000);
    const end = start + 86400;
    const url =
      'https://platform.deepseek.com/api/v0/usage/by_api_key/amount?start=' + start + '&end=' + end + '&tz=' + tz;
    const res = await fetch(url, {
      headers: { Authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return null;
    const body = await res.json();
    const d = body && body.data;
    let series;
    if (d && d.biz_data && Array.isArray(d.biz_data.series)) series = d.biz_data.series;
    else if (d && Array.isArray(d.series)) series = d.series;
    if (!series || series.length === 0) return null;
    let cost = 0;
    let tokens = 0;
    let found = false;
    for (const s of series) {
      if (!s || typeof s !== 'object') continue;
      const buckets = Array.isArray(s.buckets) ? s.buckets : [];
      for (const b of buckets) {
        const u = b && typeof b === 'object' ? b.usage : undefined;
        if (!u || typeof u !== 'object') continue;
        const hit = Number(u.PROMPT_CACHE_HIT_TOKEN) || 0;
        const miss = Number(u.PROMPT_CACHE_MISS_TOKEN) || 0;
        const out = Number(u.RESPONSE_TOKEN) || 0;
        if (hit + miss + out === 0) continue;
        found = true;
        tokens += hit + miss + out;
        const pi = isPeakTime(b.time) ? 1 : 0;
        cost +=
          (hit / 1e6) * BASE_PRICE.hit[pi] + (miss / 1e6) * BASE_PRICE.miss[pi] + (out / 1e6) * BASE_PRICE.out[pi];
      }
    }
    return found ? { amount: cost, tokens } : null;
  } catch {
    return null;
  }
}

// ==================== 余额查询（多服务商：按提供方模板抓取） ====================

/** 按「a.b[0].c」路径从 JSON 对象取值；路径不存在/中途类型不符返回 undefined */
function pathGet(obj, pathStr) {
  try {
    let cur = obj;
    const parts = String(pathStr).split('.');
    for (const p of parts) {
      const arr = /^(.+)\[(\d+)\]$/.exec(p);
      if (arr) {
        cur = cur[arr[1]];
        cur = Array.isArray(cur) ? cur[Number(arr[2])] : undefined;
      } else {
        cur = cur[p];
      }
      if (cur === undefined || cur === null) return undefined;
    }
    return cur;
  } catch {
    return undefined;
  }
}

/**
 * 按提供方模板抓取余额（移植自插件 A v0.3.0 的模板机制）。
 * 无余额接口的厂商（balance=null）返回 total 为空串（气泡显示「—」，绝不伪造数字）。
 * @param provider 提供方 id（PROVIDER_TEMPLATES 键）
 * @param key API key（Authorization 头用；模板 auth 支持 {key} 占位）
 * @param baseUrl 自定义提供方的接口地址（customBaseUrl，替换 {base} 占位）
 * @returns { currency, total, granted, toppedUp }；网络失败/响应非法抛错
 */
async function fetchProviderBalance(provider, key, baseUrl) {
  const tpl = PROVIDER_TEMPLATES[provider];
  if (!tpl) throw new Error('dsh-pet: 未知提供方 ' + provider);
  if (!tpl.balance) return { currency: tpl.currency, total: '', granted: '', toppedUp: '' };
  const url = tpl.balance.url.replace('{base}', String(baseUrl || '').replace(/\/+$/, ''));
  let last;
  for (let i = 0; i <= 3; i++) {
    try {
      const res = await fetch(url, {
        headers: { Authorization: 'Bearer ' + key, 'User-Agent': 'dsh-pet-balance' },
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) throw new Error('balance HTTP ' + res.status);
      const body = await res.json();
      const scale = typeof tpl.balance.json.scale === 'number' ? tpl.balance.json.scale : 1;
      const remaining = pathGet(body, tpl.balance.json.remaining);
      if (remaining === undefined) throw new Error('dsh-pet: 余额响应缺少字段 ' + tpl.balance.json.remaining);
      const n = Number(remaining) * scale;
      if (!isFinite(n)) throw new Error('dsh-pet: 余额数据非法字段 ' + tpl.balance.json.remaining);
      const grantedRaw = tpl.balance.json.granted ? pathGet(body, tpl.balance.json.granted) : undefined;
      const toppedRaw = tpl.balance.json.toppedUp ? pathGet(body, tpl.balance.json.toppedUp) : undefined;
      return {
        currency: tpl.currency,
        total: String(n),
        granted: grantedRaw === undefined ? '' : String(grantedRaw),
        toppedUp: toppedRaw === undefined ? '' : String(toppedRaw),
      };
    } catch (e) {
      last = e;
      if (i < 3) await new Promise((r) => setTimeout(r, 800));
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

/**
 * /balance 主逻辑：按当前提供方查询余额 + 计算今日已用 + 预警/预算判定。
 * 响应形状与插件版 wire 格式完全一致（client/balance.ts 零改动解析）。
 */
async function balanceWithUsage() {
  const settings = readWidgetSettings();
  const provider = PROVIDER_TEMPLATES[settings.provider] ? settings.provider : 'deepseek';
  const tpl = PROVIDER_TEMPLATES[provider];
  const key = resolveApiKey(provider);
  // 有余额接口的厂商统一要求 key（自定义同样——用户自负责任）；无接口厂商无需 key，余额恒「—」
  if (tpl.balance && !key)
    return {
      ok: false,
      provider,
      kind: 'deepseek',
      reason: 'credential-missing',
      message: '缺少凭证 ' + (tpl.keyRef || provider),
    };
  try {
    const data = await fetchProviderBalance(provider, key, settings.customBaseUrl);
    // total 空串 = 无余额接口：不记账、不判定预警（绝不把空值当 0 污染账本）
    const total = data.total !== '' && data.total != null ? Number(data.total) : NaN;
    const ledgerUsage = isFinite(total) ? recordLedgerUsage(total, provider) : 0;
    let mode = settings.usageMode;
    let todayUsage = isFinite(total) ? ledgerUsage : null;
    // 实时令牌模式仅 DeepSeek 平台接口适用（其它厂商无平台令牌概念 → 回落记账）
    if (settings.usageMode === 'token' && provider === 'deepseek' && isFinite(total)) {
      const token = readCredential('DEEPSEEK_PLATFORM_TOKEN');
      if (token) {
        const u = await fetchTokenUsage(token.replace(/^Bearer\s+/i, ''));
        if (u && u.amount !== undefined) todayUsage = u.amount;
        else mode = 'ledger'; // 令牌失效/无数据：回落记账模式
      } else {
        mode = 'ledger';
      }
    } else if (settings.usageMode === 'token') {
      mode = 'ledger';
    }
    // 预警/预算判定：金额合法才判定，绝不触发假提醒
    const alerts = {};
    if (settings.alertOn && isFinite(total) && total < settings.alertThreshold) {
      alerts.alert = { on: true, threshold: settings.alertThreshold, balance: Math.round(total * 100) / 100 };
    }
    if (settings.budgetOn && isFinite(todayUsage) && todayUsage > settings.budgetLimit) {
      alerts.budget = { on: true, limit: settings.budgetLimit, todayUsage: Math.round(todayUsage * 100) / 100 };
    }
    const out = { ok: true, provider, kind: 'deepseek', data, usage: { mode, todayUsage } };
    if (alerts.alert || alerts.budget) out.alerts = alerts;
    return out;
  } catch (e) {
    return {
      ok: false,
      provider,
      kind: 'deepseek',
      reason: 'fetch-error',
      message: e instanceof Error ? e.message : String(e),
    };
  }
}

// ==================== 音效目录 ====================

/** 扫描用户音效目录：返回「1 号音存在的音效组」列表（名称即显示名）。
 * 成对组（1/2 齐全）= 按压 + 松手；单段组（只有 1.mp3）= 按压响一声、松手静音（移植自插件 A v0.3.0）。 */
function scanSoundSets() {
  let files = [];
  try {
    files = fs.readdirSync(SOUND_DIR);
  } catch {
    return [];
  }
  const found = new Set();
  for (const f of files) {
    const m = /^(.+?)([12])\.mp3$/.exec(f);
    if (m) found.add(m[1]);
  }
  const sets = [];
  for (const name of found) {
    if (!isValidSoundName(name)) continue;
    const hasPress = files.includes(name + '1.mp3');
    const hasRelease = files.includes(name + '2.mp3');
    if (!hasPress) continue; // 按压是主音：只有 2.mp3 的组不收录
    sets.push({ id: name, label: name + (hasRelease ? '' : '(单段)'), single: !hasRelease });
  }
  sets.sort((a, b) => a.id.localeCompare(b.id, 'zh'));
  return sets;
}

/** 按组名+角色定位音效文件（严格校验，防路径穿越）；不存在返回 null */
function soundFile(name, role) {
  if (!isValidSoundName(name)) return null;
  const p = path.join(SOUND_DIR, name + role + '.mp3');
  return fs.existsSync(p) ? p : null;
}

/** 首次启动：把包内两套自带音效播种进用户音效目录；并迁移旧版音效目录中的用户文件 */
function seedBuiltinSounds() {
  try {
    fs.mkdirSync(SOUND_DIR, { recursive: true });
    // 旧目录迁移（历史版本 mac 曾用 ~/.dsh/dsh-pet/sound）：把用户自定义音效搬进新目录（不覆盖同名）
    if (LEGACY_SOUND_DIR !== SOUND_DIR) {
      try {
        for (const f of fs.readdirSync(LEGACY_SOUND_DIR)) {
          const src = path.join(LEGACY_SOUND_DIR, f);
          const dst = path.join(SOUND_DIR, f);
          if (fs.statSync(src).isFile() && !fs.existsSync(dst)) fs.copyFileSync(src, dst);
        }
      } catch {
        /* 旧目录不存在或不可读则跳过 */
      }
    }
    const builtin = path.join(ASSET_DIR, 'sound');
    const pairs = [
      ['小黄鸭', ['小黄鸭1.mp3', '小黄鸭2.mp3']],
      ['音效', ['音效1.mp3', '音效2.mp3']],
      // 单段音效组（移植自插件 A v0.3.0 任务结束音）：按压响一声、松手静音
      ['经验球', ['经验球1.mp3']],
      ['任务结束', ['任务结束1.mp3']],
    ];
    for (const [, files] of pairs) {
      for (const f of files) {
        const dst = path.join(SOUND_DIR, f);
        const src = path.join(builtin, f);
        if (!fs.existsSync(dst) && fs.existsSync(src)) fs.copyFileSync(src, dst);
      }
    }
  } catch {
    /* 播种失败不阻断服务 */
  }
}

// ==================== 打开音效目录（系统文件管理器） ====================

function openSoundDir() {
  return new Promise((resolve) => {
    fs.mkdirSync(SOUND_DIR, { recursive: true });
    const platform = process.platform;
    const cmd = platform === 'darwin' ? 'open' : platform === 'win32' ? 'explorer' : null;
    if (!cmd) return resolve({ ok: false, error: 'unsupported platform' });
    execFile(cmd, [SOUND_DIR], () => resolve({ ok: true }));
  });
}

// ==================== 用量记录 / 资源管理（移植自插件 A v0.3.0） ====================

/** 资源管理可操作的文件扩展名（动画：动图/视频；音效：mp3） */
const ASSET_ANIME_EXTS = ['.webm', '.mov', '.gif', '.png', '.apng'];
/** 动画分类文件夹白名单（= ANIME_FOLDER_MAP 的全部值，防路径穿越） */
const ASSET_ANIME_FOLDERS = [...new Set(ANIME_FOLDER_MAP.values())];

/** 文件名合法性（资源管理删除用）：拒绝路径分隔符/Windows 保留符/控制字符 */
function isValidAssetName(name) {
  // eslint-disable-next-line no-control-regex
  return name.length > 0 && name.length <= 128 && !/[\\/:*?"<>|\u0000-\u001f]/.test(name);
}

/**
 * 用量记录汇总（GET /usage-records 数据源）：
 * 读记账账本 → 今日 + 近 30 天 history（倒序）+ 峰值日。账本缺失/损坏 → 全零（不抛错）。
 */
function usageRecordsPayload() {
  let led = {};
  try {
    led = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8'));
  } catch {
    /* 账本不存在/损坏 → 全零 */
  }
  const today = typeof led.date === 'string' && led.date.length > 0 ? led.date : todayKey();
  const todayUsage = typeof led.todayUsage === 'number' && isFinite(led.todayUsage) ? led.todayUsage : 0;
  const todayProviders = Array.isArray(led.todayProviders) ? led.todayProviders : [];
  const history = Object.entries(led.history || {})
    .map(([date, total]) => ({
      date,
      total: Number(total) || 0,
      providers: Array.isArray(led.historyProviders && led.historyProviders[date]) ? led.historyProviders[date] : [],
    }))
    .filter((h) => h.date !== today)
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  let maxDay = null;
  for (const h of history) if (h.total > 0 && (maxDay === null || h.total > maxDay.total)) maxDay = h;
  if (todayUsage > 0 && (maxDay === null || todayUsage > maxDay.total)) maxDay = { date: today, total: todayUsage };
  return { ok: true, today, todayUsage, todayProviders, history, maxDay };
}

/**
 * 资源清单（GET /assets-list）：动画遍历 ANIME_DIR 分类文件夹、音效扫描 SOUND_DIR *.mp3。
 */
function listUserAssets() {
  const anime = [];
  for (const folder of ASSET_ANIME_FOLDERS) {
    let files = [];
    try {
      files = fs.readdirSync(path.join(animeRoot(), folder));
    } catch {
      continue; // 文件夹不存在：跳过
    }
    for (const f of files) {
      const lower = f.toLowerCase();
      if (!ASSET_ANIME_EXTS.some((e) => lower.endsWith(e))) continue;
      let size = 0;
      try {
        size = fs.statSync(path.join(animeRoot(), folder, f)).size;
      } catch {
        /* 大小读取失败按 0 */
      }
      anime.push({ folder, name: f, size });
    }
  }
  anime.sort((a, b) => (a.folder + '/' + a.name).localeCompare(b.folder + '/' + b.name, 'zh'));
  const sounds = [];
  try {
    for (const f of fs.readdirSync(SOUND_DIR)) {
      if (!/\.mp3$/i.test(f) || !isValidAssetName(f)) continue;
      let size = 0;
      try {
        size = fs.statSync(path.join(SOUND_DIR, f)).size;
      } catch {
        /* 大小读取失败按 0 */
      }
      sounds.push({ folder: '', name: f, size });
    }
  } catch {
    /* 目录不存在：无音效 */
  }
  sounds.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  return { ok: true, anime, sounds };
}

/**
 * 删除用户资源（DELETE /asset）：严格白名单校验（kind/folder/name），防路径穿越。
 * anime → ANIME_DIR/<分类文件夹>/<文件名>；sound → SOUND_DIR/<文件名>（仅 .mp3）。
 * @returns { ok: true } 成功（文件不存在也视为成功）；{ ok: false, error } 参数非法
 */
function deleteUserAsset(kind, folder, name) {
  if (kind !== 'anime' && kind !== 'sound') return { ok: false, error: 'kind 非法(anime | sound)' };
  if (!isValidAssetName(name)) return { ok: false, error: 'name 非法' };
  let target;
  if (kind === 'anime') {
    if (!ASSET_ANIME_FOLDERS.includes(folder)) return { ok: false, error: 'folder 非法' };
    const lower = name.toLowerCase();
    if (!ASSET_ANIME_EXTS.some((e) => lower.endsWith(e))) return { ok: false, error: '扩展名不支持' };
    target = path.join(animeRoot(), folder, name);
  } else {
    if (!/\.mp3$/i.test(name)) return { ok: false, error: '音效仅支持 .mp3' };
    target = path.join(SOUND_DIR, name);
  }
  try {
    fs.rmSync(target, { force: true });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true };
}

// ==================== HTTP 服务 ====================

/** JSON 响应 */
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

/** 静态文件响应（带缓存头；mp4/webm 视频需 Range 支持，这里客户端不拉 Range，直接整体返回） */
function sendFile(res, filePath, contentType) {
  try {
    const data = fs.readFileSync(filePath);
    res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': data.length, 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch {
    sendJson(res, 404, { error: 'not found' });
  }
}

/** 读取请求体（上限 256KB） */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 256 * 1024) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** 从 query 中取 set 参数（音效组名，未编码的中文由 URLSearchParams 处理） */
function soundSetFromUrl(url) {
  try {
    return new URL(url, 'http://localhost').searchParams.get('set') || '';
  } catch {
    return '';
  }
}

// ==================== 动画文件夹文件系统监听（fs.watch → SSE 推送） ====================
/** SSE 订阅客户端集合（响应对象；连接断开自动移除） */
const animeWatchers = new Set();

/**
 * 向所有 SSE 客户端广播「动画文件夹有变化」事件。
 * fs.watch 一次操作可能产生多个事件，这里做 500ms 防抖：静默 500ms 后才推送一次。
 */
let animeBroadcastTimer = null;
function animeChanged() {
  if (animeBroadcastTimer !== null) clearTimeout(animeBroadcastTimer);
  animeBroadcastTimer = setTimeout(() => {
    animeBroadcastTimer = null;
    for (const res of animeWatchers) {
      try {
        res.write('data: changed\n\n');
      } catch {
        /* 客户端已断开：忽略写失败 */
      }
    }
  }, 500);
}

/**
 * 启动动画文件夹监听（fs.watch 递归：文件增删改名即时感知，无轮询、无额外权限）。
 * macOS 走 FSEvents、Windows 走 ReadDirectoryChangesW，均为系统原生事件。
 * 注意：网络盘/部分移动介质可能不投递事件——客户端另有每小时兜底扫描。
 * 提供商切换时重新调用本函数：关闭旧 watcher、指向新提供商根目录。
 */
let animeWatcher = null;
function watchAnimeDir() {
  try {
    if (animeWatcher) {
      try {
        animeWatcher.close();
      } catch {
        /* 旧 watcher 已失效：忽略 */
      }
    }
    animeWatcher = fs.watch(animeRoot(), { recursive: true }, (_event, _name) => animeChanged());
  } catch {
    /* 目录监听失败（如网络盘）：客户端每小时兜底扫描仍可生效 */
  }
}

/** 启动服务器：返回 { port }（随机可用端口，由 main.cjs 注入页面地址） */
function startServer() {
  return new Promise((resolve) => {
    migrateUserData(); // 旧插件共享目录 → DeepSeek.Pet 独立目录（文件级迁移，不覆盖）
    // 提供商层初始化：旧平铺布局迁入 anime/deepseek/，再按当前提供商定位动画根
    currentAnimeProvider = readWidgetSettings().provider || 'deepseek';
    migrateToProviderLayout();
    migrateAnimeFolders();
    seedBuiltinSounds();
    seedAnimeDirs();
    ensureProviderSkeleton(path.join(ANIME_DIR, providerFolderName('deepseek')));
    ensureProviderSkeleton(animeRoot()); // 非 deepseek 提供商：只建空骨架（素材由用户放入）
    watchAnimeDir(); // 动画文件夹文件系统监听（播种完成后才挂接，避免自触发）
    const server = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url || '/', 'http://localhost');
        let rest = decodeURIComponent(url.pathname.slice(1)); // 去掉开头 /
        const prefix = 'dsh-pet-7340/';
        const isPetRoute = rest.startsWith(prefix);
        if (isPetRoute) rest = rest.slice(prefix.length);

        // ---- 独立版应用页面（非宠物路由） ----
        if (!isPetRoute) {
          if (rest === '' || rest === 'index.html')
            return sendFile(res, path.join(__dirname, 'index.html'), 'text/html; charset=utf-8');
          if (rest === 'renderer.js')
            return sendFile(res, path.join(__dirname, '..', 'dist', 'renderer.js'), 'text/javascript; charset=utf-8');
          return sendJson(res, 404, { error: 'not found' });
        }

        // ---- 宠物路由（与插件版 host 同构） ----
        // 应用页面（宠物窗口加载地址 http://127.0.0.1:<port>/dsh-pet-7340/，与根路径双入口）
        if (rest === '' || rest === 'index.html')
          return sendFile(res, path.join(__dirname, 'index.html'), 'text/html; charset=utf-8');
        // 宠物默认配置层（包内 config.jsonc）
        if (rest === 'config.jsonc')
          return sendFile(res, path.join(ASSET_DIR, 'config.jsonc'), 'application/json; charset=utf-8');
        // 用户覆盖配置层（main-config.json；缺失 → 空对象回落默认）
        if (rest === 'config') {
          if (req.method === 'GET') {
            try {
              const raw = fs.readFileSync(USER_CONFIG_PATH, 'utf8');
              return sendJson(res, 200, JSON.parse(raw));
            } catch {
              return sendJson(res, 200, {});
            }
          }
          return sendJson(res, 405, { error: 'method not allowed' });
        }
        // 余额 + 今日已用
        if (rest === 'balance') {
          if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
          return sendJson(res, 200, await balanceWithUsage());
        }
        // 余额刷新触发（客户端轻量轮询用，直接回 ok）
        if (rest === 'balance/trigger') return sendJson(res, 200, { ok: true });
        // 挂件设置
        if (rest === 'widget-settings') {
          if (req.method === 'GET') {
            const s = readWidgetSettings();
            return sendJson(res, 200, { ...s, balanceSupported: PROVIDER_TEMPLATES[s.provider]?.balance != null });
          }
          if (req.method === 'PUT') {
            try {
              const body = await readBody(req);
              const prevProvider = readWidgetSettings().provider || 'deepseek';
              const merged = writeWidgetSettings(JSON.parse(body));
              // 提供商切换：动画根目录跟随（建骨架 → 重监听新目录 → SSE 广播，客户端自动重扫动画池）
              if (merged.provider !== prevProvider) {
                currentAnimeProvider = merged.provider;
                ensureProviderSkeleton(animeRoot());
                watchAnimeDir();
                animeChanged();
              }
              return sendJson(res, 200, {
                ok: true,
                settings: { ...merged, balanceSupported: PROVIDER_TEMPLATES[merged.provider]?.balance != null },
              });
            } catch {
              return sendJson(res, 400, { error: 'invalid JSON body' });
            }
          }
          return sendJson(res, 405, { error: 'method not allowed' });
        }
        // 用量记录（移植自插件 A v0.3.0）：账本汇总（今日 + 近 30 天 + 峰值日）
        if (rest === 'usage-records') {
          if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
          return sendJson(res, 200, usageRecordsPayload());
        }
        // 资源管理（移植自插件 A v0.3.0）：清单 + 删除（严格校验防路径穿越）
        if (rest === 'assets-list') {
          if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
          return sendJson(res, 200, listUserAssets());
        }
        if (rest === 'asset') {
          if (req.method !== 'DELETE') return sendJson(res, 405, { error: 'method not allowed' });
          const kind = url.searchParams.get('kind');
          const folder = url.searchParams.get('folder') || '';
          const name = url.searchParams.get('name') || '';
          const r = deleteUserAsset(kind, folder, name);
          return sendJson(res, r.ok ? 200 : 400, r.ok ? { ok: true } : { ok: false, error: r.error });
        }
        // 音效列表（每次打开菜单实时扫描）
        if (rest === 'sound-sets') return sendJson(res, 200, { sets: scanSoundSets() });
        // 音效文件：press.mp3 / release.mp3 ?set=<名称>（<名称>1/2.mp3）
        if (rest === 'sound/press.mp3' || rest === 'sound/release.mp3') {
          const name = soundSetFromUrl(req.url);
          const file = soundFile(name, rest === 'sound/press.mp3' ? '1' : '2');
          if (!file) return sendJson(res, 404, { error: 'sound set not found: ' + name });
          return sendFile(res, file, 'audio/mpeg');
        }
        // 插件本地 API key（GET 只回 hasKey，绝不回传 key 本体；多服务商：按 ?provider= 或 body.provider 操作）
        if (rest === 'api-key') {
          if (req.method === 'GET') {
            const provider = url.searchParams.get('provider') || 'deepseek';
            if (!/^[a-z0-9_-]{1,32}$/.test(provider)) return sendJson(res, 400, { error: 'provider 非法' });
            return sendJson(res, 200, { hasKey: !!readApiKey(provider) });
          }
          if (req.method === 'PUT') {
            try {
              const body = JSON.parse(await readBody(req));
              // provider 优先 query（新 client），body.provider 兜底（兼容旧包）
              const provider =
                url.searchParams.get('provider') ||
                (typeof body.provider === 'string' ? body.provider : '') ||
                'deepseek';
              if (!/^[a-z0-9_-]{1,32}$/.test(provider)) return sendJson(res, 400, { error: 'provider 非法' });
              const key = typeof body.key === 'string' ? body.key.trim() : '';
              if (!key || key.length > 512) return sendJson(res, 400, { error: 'key 非法(非空、≤512 字符)' });
              writeApiKey(provider, key);
              // 自定义提供方：接口地址一并落 widget-settings（余额查询拼接用）
              if (provider === 'custom' && typeof body.baseUrl === 'string') {
                const merged2 = writeWidgetSettings({ customBaseUrl: body.baseUrl });
                return sendJson(res, 200, { ok: true, hasKey: true, customBaseUrl: merged2.customBaseUrl });
              }
              return sendJson(res, 200, { ok: true, hasKey: true });
            } catch {
              return sendJson(res, 400, { error: 'invalid JSON body' });
            }
          }
          return sendJson(res, 405, { error: 'method not allowed' });
        }
        // 打开动画文件夹（DIY 入口）：macOS 用 open、Windows 用 explorer；打开当前提供商的动画目录
        if (rest === 'open-anime-dir') {
          if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
          try {
            ensureProviderSkeleton(animeRoot());
            if (process.platform === 'win32') execFile('explorer', [animeRoot()]);
            else execFile('open', [animeRoot()]);
            return sendJson(res, 200, { ok: true });
          } catch (e) {
            return sendJson(res, 500, { error: String(e) });
          }
        }
        // 打开音效目录（系统文件管理器）
        if (rest === 'open-sound-dir') {
          if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
          return sendJson(res, 200, await openSoundDir());
        }
        // 主显示器信息（多屏支持：宠物默认角落定位锚定主屏，拖拽/漫游可跨越整个虚拟桌面）
        if (rest === 'display-info') {
          const info = displayInfoProvider ? displayInfoProvider() : null;
          if (!info) return sendJson(res, 200, { primary: { x: 0, y: 0, width: 800, height: 600 } });
          return sendJson(res, 200, info);
        }
        // 动画文件夹变化事件流（SSE）：fs.watch 发现文件增删 → 推送 changed，客户端即时重扫
        if (rest === 'anime-events') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });
          res.write('retry: 3000\n\n');
          animeWatchers.add(res);
          req.on('close', () => animeWatchers.delete(res));
          return;
        }
        // 动画文件夹文件清单（DIY 随机池：客户端按文件夹内实际文件纯随机选取）
        if (rest === 'anime-files') {
          const out = {};
          const EXTS = ['.webm', '.mov', '.gif', '.png', '.apng']; // 支持的动图/视频格式（GIF/APNG 走 img 渲染）
          for (const folder of new Set(ANIME_FOLDER_MAP.values())) {
            const names = new Set();
            try {
              for (const f of fs.readdirSync(path.join(animeRoot(), folder))) {
                const lower = f.toLowerCase();
                if (EXTS.some((e) => lower.endsWith(e))) names.add(f); // 完整文件名（含扩展名，驱动渲染路径分派）
              }
            } catch {
              /* 文件夹不存在则回落配置名单 */
            }
            // 文件夹被清空时回落配置名单，保证有动画可播（素材由包内兜底提供）
            if (names.size === 0) {
              for (const [n, fd] of ANIME_FOLDER_MAP) {
                if (fd === folder) names.add(n);
              }
            }
            out[folder] = [...names].sort();
          }
          return sendJson(res, 200, out);
        }
        // 动画素材（webm；名称防路径穿越；优先用户动画目录（DIY），缺失回落包内）
        if (rest.startsWith('thumb/')) {
          const name = rest.slice('thumb/'.length);
          if (!name || name.includes('/') || name.includes('..')) return sendJson(res, 400, { error: 'bad path' });
          const ext = (name.match(/\.(webm|mov|gif|png|apng)$/i) || [])[1];
          const base = ext ? name.slice(0, -(ext.length + 1)) : name; // 映射键为不带扩展名的动画名
          const folder = ANIME_FOLDER_MAP.get(base);
          const mime = ext === 'gif' ? 'image/gif' : ext === 'png' || ext === 'apng' ? 'image/png' : 'video/webm';
          if (folder) {
            const extPath = path.join(animeRoot(), folder, name);
            if (fs.existsSync(extPath)) return sendFile(res, extPath, mime);
          }
          // DIY 文件（自定义名，不在配置映射中）：反向扫描所有类别文件夹定位
          {
            const hit = findAnimeFile(name);
            if (hit) return sendFile(res, hit, mime);
          }
          // 包内回落（包内仅 webm 原版素材）
          return sendFile(res, path.join(ASSET_DIR, 'webm', ext ? name : name + '.webm'), 'video/webm');
        }
        // 字体（气泡用上首软糖体）
        if (rest.startsWith('font/')) {
          const name = rest.slice('font/'.length);
          if (!name || name.includes('/') || name.includes('..')) return sendJson(res, 400, { error: 'bad path' });
          return sendFile(res, path.join(ASSET_DIR, 'fonts', name), 'font/ttf');
        }
        // 通知图标（系统通知功能占位；独立版 v1 未接通知，路由保留供后续使用）
        if (rest.startsWith('pic/')) {
          const name = rest.slice('pic/'.length);
          if (!name || name.includes('/') || name.includes('..')) return sendJson(res, 400, { error: 'bad path' });
          return sendFile(res, path.join(ASSET_DIR, 'pic', name), 'image/png');
        }
        return sendJson(res, 404, { error: 'not found: ' + rest });
      } catch (e) {
        return sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
      }
    });
    // 端口：默认随机空闲（正式应用每次启动随机端口，主进程转告渲染层）；
    // 预览/调试场景可用环境变量 DSH_PET_PORT 固定端口（预览窗地址一次拉起长期有效）
    const port = process.env.DSH_PET_PORT ? Number(process.env.DSH_PET_PORT) : 0;
    server.listen(port, '127.0.0.1', () => {
      resolve({ port: server.address().port, server });
    });
  });
}

module.exports = { startServer, setDisplayInfoProvider };
