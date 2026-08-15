// 面试复盘教练 · 转写函数（Supabase Edge Function）
// 功能：接收录音 base64 → 调火山 ASR（极速版）→ 返回文字稿
// 部署后需在 Supabase 配置两个 Secret：
//   VOLC_ASR_APP_ID     = 火山 ASR 的 appid
//   VOLC_ASR_ACCESS_TOKEN = 火山 ASR 的 token

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// 把 ArrayBuffer 转成 base64（分块处理，避免大文件爆栈）
function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000; // 32KB 一块
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

// 调火山 ASR
async function callVolcanoASR(audioBase64: string, format: string) {
  const appid = Deno.env.get("VOLC_ASR_APP_ID");
  const token = Deno.env.get("VOLC_ASR_ACCESS_TOKEN");

  if (!appid || !token) {
    throw new Error("未配置 Secret：VOLC_ASR_APP_ID 或 VOLC_ASR_ACCESS_TOKEN");
  }

  const reqBody = {
    app: {
      appid,
      token,
      cluster: "volc.bigasr.auc_turbo",
    },
    user: {
      uid: "interview-review",
    },
    audio: {
      data: audioBase64,
      format, // m4a / mp3 / wav
    },
    request: {
      reqid: crypto.randomUUID(),
    },
  };

  const resp = await fetch(
    "https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Api-App-Key": appid,
        "X-Api-Access-Key": token,
        "X-Api-Resource-Id": "volc.bigasr.auc_turbo",
        "X-Api-Request-Id": crypto.randomUUID(),
        "X-Api-Sequence": "-1",
      },
      body: JSON.stringify(reqBody),
    }
  );

  const statusCode = resp.headers.get("X-Api-Status-Code");
  const raw = await resp.text();
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(raw);
  } catch {
    data = { raw };
  }
  return { statusCode, data };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const body = await req.json();
    const { audioBase64, format = "m4a" } = body;

    if (!audioBase64) {
      return new Response(
        JSON.stringify({ ok: false, error: "缺少 audioBase64 字段" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const { statusCode, data } = await callVolcanoASR(audioBase64, format);

    // 20000000 = 成功，20000003 = 静音
    if (statusCode === "20000000") {
      const result = (data as { result?: { text?: string; utterances?: unknown[] } }).result || {};
      return new Response(
        JSON.stringify({
          ok: true,
          text: result.text || "",
          utterances: result.utterances || [],
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (statusCode === "20000003") {
      return new Response(
        JSON.stringify({ ok: true, text: "", utterances: [], note: "未检测到语音（静音）" }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    return new Response(
      JSON.stringify({
        ok: false,
        statusCode,
        message: (data as { message?: string }).message || "转写失败",
      }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (e) {
    return new Response(
      JSON.stringify({ ok: false, error: (e as Error).message }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
