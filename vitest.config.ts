import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Windows 上全速并发时，SAPI COM、Edge 无头 PDF、SQLite 临时库等重型测试会互相挤占资源
    // 产生随机失败；限制 worker 数后 85 个文件基本稳定，剩余偶发抖动用一次重试兜底
    // （真正的确定性失败重试后依然失败，不会被掩盖）。
    maxWorkers: 4,
    retry: 1,
  },
})
