import { useEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'

export function Dialog({
  title,
  close,
  children,
  wide = false,
}: {
  title: string
  close: () => void
  children: ReactNode
  wide?: boolean
}) {
  const el = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = el.current!
    node.showModal()
    const target = node.querySelector<HTMLElement>('[data-focus]')
    target?.focus()
    return () => node.close()
  }, [])
  return (
    <dialog
      ref={el}
      className={'panel modal' + (wide ? ' wide' : '')}
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const rect = e.currentTarget.getBoundingClientRect()
          if (
            e.clientX < rect.left ||
            e.clientX > rect.right ||
            e.clientY < rect.top ||
            e.clientY > rect.bottom
          )
            close()
        }
      }}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <div className="panel-head">
        <h2>{title}</h2>
        <button className="icon-btn" onClick={close} aria-label="Close">
          <X />
        </button>
      </div>
      {children}
    </dialog>
  )
}
