// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TypeToConfirmDialog } from './TypeToConfirmDialog'

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
})
afterEach(cleanup)

const setup = (props: Partial<Parameters<typeof TypeToConfirmDialog>[0]> = {}) => {
  const onConfirm = vi.fn()
  const ui = (open: boolean) => <TypeToConfirmDialog open={open} title="Remove it?" expected="paypal" confirmLabel="Remove" danger onConfirm={onConfirm} onCancel={() => undefined} {...props}>Cannot be undone.</TypeToConfirmDialog>
  const view = render(ui(true))
  return { onConfirm, view, ui }
}
const confirmButton = () => screen.getByRole('button', { name: 'Remove' }) as HTMLButtonElement
const input = () => screen.getByLabelText(/Type paypal to confirm/) as HTMLInputElement

describe('TypeToConfirmDialog', () => {
  it('keeps confirm disabled until the exact text is typed', () => {
    const { onConfirm } = setup()
    expect(confirmButton().disabled).toBe(true)
    fireEvent.change(input(), { target: { value: 'paypa' } })
    expect(confirmButton().disabled).toBe(true)
    fireEvent.change(input(), { target: { value: 'PayPal' } })
    expect(confirmButton().disabled).toBe(true)
    fireEvent.click(confirmButton())
    expect(onConfirm).not.toHaveBeenCalled()
    fireEvent.change(input(), { target: { value: 'paypal' } })
    expect(confirmButton().disabled).toBe(false)
    fireEvent.click(confirmButton())
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('Enter in the input confirms only when the text matches', () => {
    const { onConfirm } = setup()
    fireEvent.change(input(), { target: { value: 'pay' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(onConfirm).not.toHaveBeenCalled()
    fireEvent.change(input(), { target: { value: 'paypal' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('stays locked when confirmDisabled is set, even with the right text', () => {
    const { onConfirm } = setup({ confirmDisabled: true })
    fireEvent.change(input(), { target: { value: 'paypal' } })
    expect(confirmButton().disabled).toBe(true)
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('clears the input when it closes and opens again', () => {
    const { view, ui } = setup()
    fireEvent.change(input(), { target: { value: 'paypal' } })
    view.rerender(ui(false))
    view.rerender(ui(true))
    expect(input().value).toBe('')
    expect(confirmButton().disabled).toBe(true)
  })

  it('requireTyping=false shows no input and confirms freely', () => {
    const { onConfirm } = setup({ requireTyping: false })
    expect(screen.queryByLabelText(/Type paypal to confirm/)).toBeNull()
    fireEvent.click(confirmButton())
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })
})
