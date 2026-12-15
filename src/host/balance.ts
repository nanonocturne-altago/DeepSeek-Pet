/**
 * 余额查询（host 半侧）：按「提供方模板」抓取各服务商的余额接口（多服务商支持）。
 *
 * 设计（移植自插件 A v0.3.0 的 API 模板机制，精简版）：
 * - 数据源按「提供方 id」寻址（来源 = widget-settings.provider，用户在桌宠菜单「提供」行选择）；
 * - 有余额接口的厂商按模板抓取（url / json 路径 / 乘数）；无公开余额接口的厂商
 *   显式返回 total 空串（气泡显示「—」，绝不静默伪造 0 余额）；
 * - key 由调用方经 DSH 官方 credentialRef 解析后注入（不直接读 .credentials.yaml）；
 * - 网络超时 + 重试（实测该环境对境外端点间歇性超时）。
 *
 * 与其他文件的关系：仅被 src/host/index.ts 的 balanceWithUsage() 调用；
 * BalanceResult 是 client/host 同构的 wire 格式（经 /balance 路由 JSON 下发），
 * 改字段时需同步 client 半侧的渲染与类型定义。
 */

/** 抓取超时（ms） */
const FETCH_TIMEOUT_MS = 20_000;
/** 单次抓取失败后的重试次数（失败间隔 0.8s 线性退避） */
const RETRIES = 3;

/** 一个服务商的余额查询模板 */
export interface ProviderBalanceTemplate {
  /** 显示名（API 弹窗标题等展示用） */
  name: string;
  /** 币种（USD=$、其它=¥，气泡展示用） */
  currency: string;
  /** 回落 DSH 凭据存储/环境变量时的凭据名（'' = 无需 key，如本地模型） */
  keyRef: string;
  /** 余额接口模板；null = 无公开余额接口（余额「—」） */
  balance: {
    url: string;
    json: { remaining: string; granted?: string; toppedUp?: string; scale?: number };
    /** 是否使用自定义接口地址（custom 提供方，url 里 {base} 占位替换） */
    customBase?: boolean;
  } | null;
}

/**
 * 提供方余额模板（与独立版 electron/server.cjs 的 PROVIDER_TEMPLATES 同构，新增厂商两端同步改）。
 * json 路径支持 a.b[0].c 数组下标；scale 为取值后的乘数（如 Novita 美分→元）。
 */
export const PROVIDER_TEMPLATES: Record<string, ProviderBalanceTemplate> = {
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

/** 重构后的响应（client 端与 host 端同构使用） */
export type BalanceResult =
  | {
      ok: true;
      provider: string;
      kind: 'deepseek';
      data: { currency: string; total: string; granted: string; toppedUp: string };
    }
  | { ok: false; provider: string; reason: 'unsupported' | 'credential-missing' | 'fetch-error'; message?: string };

/** 按「a.b[0].c」路径从 JSON 对象取值；路径不存在/中途类型不符返回 undefined */
function pathGet(obj: unknown, pathStr: string): unknown {
  try {
    let cur: unknown = obj;
    for (const p of String(pathStr).split('.')) {
      const arr = /^(.+)\[(\d+)\]$/.exec(p);
      if (arr) {
        const o = (cur as Record<string, unknown>)[arr[1]];
        cur = Array.isArray(o) ? o[Number(arr[2])] : undefined;
      } else {
        cur = (cur as Record<string, unknown>)[p];
      }
      if (cur === undefined || cur === null) return undefined;
    }
    return cur;
  } catch {
    return undefined;
  }
}

/** fetch 一次，带超时；失败抛错（调用方决定是否重试） */
async function fetchOnce(url: string, key: string): Promise<Response> {
  return fetch(url, {
    headers: { Authorization: 'Bearer ' + key, 'User-Agent': 'dsh-pet-balance' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
}

/**
 * fetch + 重试：单次失败后固定等待 0.8s 再试（最多 1+RETRIES 次请求，线性退避）。
 * 全部失败抛出最后一次错误，由 queryProviderBalance 统一转为 { ok:false, reason:'fetch-error' }。
 */
async function fetchWithRetry(url: string, key: string): Promise<Response> {
  let last: unknown;
  for (let i = 0; i <= RETRIES; i++) {
    try {
      return await fetchOnce(url, key);
    } catch (e) {
      last = e;
      if (i < RETRIES) await new Promise((r) => setTimeout(r, 800));
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

/**
 * 按提供方模板抓取余额。
 * 无余额接口的厂商（balance=null）返回 total 空串（气泡显示「—」，绝不伪造数字）。
 * @param provider 提供方 id（PROVIDER_TEMPLATES 键）
 * @param key API key（Authorization 头用）
 * @param baseUrl 自定义提供方的接口地址（替换 {base} 占位）
 * @returns { currency, total, granted, toppedUp }；网络失败/响应非法抛错
 */
async function fetchProviderBalance(
  provider: string,
  key: string,
  baseUrl: string,
): Promise<{ currency: string; total: string; granted: string; toppedUp: string }> {
  const tpl = PROVIDER_TEMPLATES[provider];
  if (!tpl) throw new Error('dsh-pet: 未知提供方 ' + provider);
  if (!tpl.balance) return { currency: tpl.currency, total: '', granted: '', toppedUp: '' };
  const url = tpl.balance.url.replace('{base}', String(baseUrl || '').replace(/\/+$/, ''));
  const res = await fetchWithRetry(url, key);
  if (!res.ok) throw new Error('balance HTTP ' + res.status);
  const body: unknown = await res.json();
  const scale = typeof tpl.balance.json.scale === 'number' ? tpl.balance.json.scale : 1;
  const remaining = pathGet(body, tpl.balance.json.remaining);
  if (remaining === undefined) throw new Error('dsh-pet: 余额响应缺少字段 ' + tpl.balance.json.remaining);
  const n = Number(remaining) * scale;
  if (!Number.isFinite(n)) throw new Error('dsh-pet: 余额数据非法字段 ' + tpl.balance.json.remaining);
  const grantedRaw = tpl.balance.json.granted ? pathGet(body, tpl.balance.json.granted) : undefined;
  const toppedRaw = tpl.balance.json.toppedUp ? pathGet(body, tpl.balance.json.toppedUp) : undefined;
  return {
    currency: tpl.currency,
    total: String(n),
    granted: grantedRaw === undefined ? '' : String(grantedRaw),
    toppedUp: toppedRaw === undefined ? '' : String(toppedRaw),
  };
}

/**
 * 按提供方查询余额。
 * @param provider 提供方 id（widget-settings.provider）
 * @param resolveKey 凭证解析：ref 名 → key（由调用方注入 ctx.credentials.resolve）
 * @param baseUrl 自定义提供方的接口地址（customBaseUrl，非 custom 时忽略）
 * @returns 结构化结果：成功 / 不支持 / 缺凭证 / 抓取失败（失败带 message，绝不返回伪造数字）
 */
export async function queryProviderBalance(
  provider: string,
  resolveKey: (ref: string) => Promise<string | undefined>,
  baseUrl: string,
): Promise<BalanceResult> {
  const tpl = PROVIDER_TEMPLATES[provider];
  if (!tpl) return { ok: false, provider, reason: 'unsupported' };

  let key: string | undefined;
  // 有余额接口的厂商统一要求 key（自定义同样——用户自负责任）；无接口厂商无需 key，余额恒「—」
  if (tpl.balance && tpl.keyRef) {
    key = await resolveKey(tpl.keyRef);
    if (!key) return { ok: false, provider, reason: 'credential-missing', message: '缺少凭证 ' + tpl.keyRef };
  } else {
    key = ''; // 无需 key 的提供方
  }

  try {
    const data = await fetchProviderBalance(provider, key, baseUrl);
    return { ok: true, provider, kind: 'deepseek', data };
  } catch (e) {
    return { ok: false, provider, reason: 'fetch-error', message: e instanceof Error ? e.message : String(e) };
  }
}
