import { useEffect, useRef, useState } from "react"
import { Button } from "@heroui/react"
import { ChevronRight, Square } from "lucide-react"
import type { BackgroundProcess } from "../../packages/protocol"
import { api, native } from "../../packages/ui/shared"

type Job = Omit<BackgroundProcess, "output"> & { output?: string }

// Process output lives in runner memory. Only poll while a process is present,
// and only request output for the expanded row.
export function Processes({
  thread,
  latest,
  notify,
}: {
  thread: string
  latest?: string
  notify: (message: string) => void
}) {
  const [jobs, setJobs] = useState<Job[]>([])
  const [logs, expand] = useState<string>()
  const [pending, stopPending] = useState<string>()
  const output = useRef<HTMLPreElement>(null)
  useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        const next = await api<Job[]>("processes", { thread, logs })
        if (disposed) return
        setJobs(next)
        if (!next.length) return
      } catch {
        if (disposed) return
      }
      timer = setTimeout(refresh, document.hidden ? 5000 : logs ? 850 : 2000)
    }
    void refresh()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [thread, latest, logs, pending])
  const text = jobs.find((p) => p.id === logs)?.output
  useEffect(() => {
    if (output.current) output.current.scrollTop = output.current.scrollHeight
  }, [text])
  async function stop(id: string) {
    stopPending(id)
    try {
      await api("process-stop", { thread, id })
      setJobs((current) => current.filter((p) => p.id !== id))
      notify("Background process stopped")
    } catch (e) {
      notify((e as Error).message)
    } finally {
      stopPending(undefined)
    }
  }
  if (!jobs.length) return null
  return (
    <section className="processes toolDetail" aria-label="Background processes">
      {jobs.map((job) => {
        const open = logs === job.id
        const address = job.addresses.find(
          (a) => /^(?:127\.\d+\.\d+\.\d+|\[::1\]):\d+$/.test(a) && !a.endsWith(":3300"),
        )
        const url = address ? "http://" + address : undefined
        return (
          <div key={job.id}>
            <div className="processRow">
              <i className="dot" aria-hidden />
              {url && (
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => {
                    if (native && !e.metaKey) {
                      e.preventDefault()
                      native.postMessage({ action: "browser", url })
                    }
                  }}
                >
                  {address}
                </a>
              )}
              <Button
                size="sm"
                variant="ghost"
                className="jobLogs"
                aria-label={"Logs for " + job.command}
                aria-expanded={open}
                onPress={() => expand(open ? undefined : job.id)}
              >
                <span className="ellipsis" title={job.command}>
                  {job.command}
                </span>
                <ChevronRight size={13} aria-hidden />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="jobStop"
                aria-label={"Stop " + job.command}
                isPending={pending === job.id}
                isDisabled={!!pending}
                onPress={() => void stop(job.id)}
              >
                <Square size={12} /> Stop
              </Button>
            </div>
            {open && (
              <pre ref={output} tabIndex={0}>
                $ {job.command}
                {"\n\n"}
                {text === undefined ? "Loading…" : text || "No output yet."}
              </pre>
            )}
          </div>
        )
      })}
    </section>
  )
}
