import React from 'react'

// Keep the original service message accessible without making long IPC
// exceptions the headline. Do not promise a retry or success we cannot prove.
export function briefIssue(text: string) {
  const clean = text
    .trim()
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
  if (/工作目录隔离|写入隔离|权限|拒绝写入|审批|禁止/.test(clean))
    return clean.split('\n')[0].slice(0, 120)
  if (/SOTA|主控|复核|重试|重连|接手|保留|未发送/.test(clean)) return clean.split('\n')[0].slice(0, 120)
  if (/登录|authenticate|authentication required|unauthorized|not logged in/i.test(clean))
    return '登录状态需要确认，请在原应用检查。'
  if (/额度已用尽|余额不足|insufficient (balance|credits)|quota exceeded/i.test(clean))
    return '当前额度不足，请检查可用额度。'
  if (/ETIMEDOUT|timed? ?out|超时/i.test(clean)) return '等待回复超时，请先确认任务进度。'
  if (/ECONNRESET|ECONNREFUSED|socket hang up|fetch failed|network error/i.test(clean))
    return '连接中断，请检查网络和应用状态。'
  if (/^([A-Z_]{4,}|Traceback)|^(\{|\[).*("error"|code)|^原生服务内部错误/.test(clean))
    return '应用未能完成请求，请展开查看原因。'
  return clean.length > 105 ? clean.slice(0, 102) + '…' : clean
}
export function Problem({ text }: { text: string }) {
  const short = briefIssue(text)
  return short === text ? (
    <span>{text}</span>
  ) : (
    <details className="error-detail">
      <summary>{short}</summary>
      <pre>{text}</pre>
    </details>
  )
}
