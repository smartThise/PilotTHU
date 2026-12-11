const LABELS: Record<string, string> = {
  "lib.pptxrender.311456c35da6": "嵌入内容",
  "lib.pptxrender.465bf7f89508": "压缩包内未找到 ppt/slides/slideN.xml（可能不是 .pptx）",
  "lib.pptxrender.53f92c063963": "对象",
  "lib.pptxrender.5547406e74d1": "图片过大未渲染",
  "lib.pptxrender.8cb443ab8379": "图表",
  "lib.pptxrender.b5c59e63ba8f": "未能解析任何幻灯片",
  "lib.pptxrender.e957a1c1958c": "图片（格式不支持）",
  "lib.ziptree.2c7d571eccc7": "ZIP 局部文件头损坏，无法解压该条目",
  "lib.ziptree.310739c83167": "暂不支持的 ZIP 压缩方式 ({method})，请下载查看",
  "lib.ziptree.465bf7f89508": "压缩包内未找到 ppt/slides/slideN.xml（可能不是 .pptx）",
  "lib.ziptree.732ef6430c80": "ZIP 数据越界，文件可能损坏",
  "lib.ziptree.802ee7801233": "未找到 ZIP 目录结尾（EOCD），文件可能损坏",
  "lib.ziptree.8bcdc7156f9f": "暂不支持 ZIP64 格式，请下载查看",
  "lib.ziptree.8ec67ebd5d24": "解压后内容超过预览大小限制",
  "lib.ziptree.97befa4e485c": "当前环境不支持解压（缺 DecompressionStream），请下载查看",
  "lib.ziptree.c63d5a292e55": "该条目是目录，无法解压",
  "lib.ziptree.d9346a6de600": "ZIP 目录为空或解析失败",
};

export function t(key: string, params?: Record<string, string | number>): string {
  let out = LABELS[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replace(`{${k}}`, String(v));
    }
  }
  return out;
}
