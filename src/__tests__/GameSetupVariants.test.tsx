import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { GameSetup } from '../components/GameSetup'

afterEach(cleanup)

describe('GameSetup 12x12 and variant selector (T-026)', () => {
  it('offers 12x12 from the config and shows difficulty for it', async () => {
    const user = userEvent.setup()
    const onStartGame = vi.fn()
    render(<GameSetup onStartGame={onStartGame} />)

    await user.click(screen.getByRole('button', { name: '12×12' }))

    expect(screen.getByText('Difficulty')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Hard' }))
    await user.click(screen.getByRole('button', { name: 'Start Game' }))

    // Classic keeps the original two-argument call shape.
    expect(onStartGame).toHaveBeenCalledWith(12, 'hard')
  })

  it('lists all four configured sizes', () => {
    render(<GameSetup onStartGame={vi.fn()} />)

    expect(screen.getByRole('button', { name: '4×4' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '6×6' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '9×9' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '12×12' })).toBeInTheDocument()
  })

  it('defaults to Classic with Anti-Knight enabled only for 9/12', () => {
    render(<GameSetup onStartGame={vi.fn()} />)

    const classic = screen.getByRole('button', { name: 'Classic' })
    const antiKnight = screen.getByRole('button', { name: 'Anti-Knight' })
    expect(classic).toHaveAttribute('aria-pressed', 'true')
    expect(antiKnight).toHaveAttribute('aria-pressed', 'false')
    // Visible plain-language rule text (REQ-091(6)).
    expect(
      screen.getByText(/Anti-Knight: no two cells a knight's move apart/)
    ).toBeInTheDocument()
    // 9x9 is a supported size on first render.
    expect(antiKnight).not.toBeDisabled()
  })

  it('resets Anti-Knight to Classic and explains availability for 4x4', async () => {
    const user = userEvent.setup()
    render(<GameSetup onStartGame={vi.fn()} />)

    await user.click(screen.getByRole('button', { name: '9×9' }))
    await user.click(screen.getByRole('button', { name: 'Anti-Knight' }))
    expect(
      screen.getByRole('button', { name: 'Anti-Knight' })
    ).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByRole('button', { name: '4×4' }))

    expect(screen.getByRole('button', { name: 'Classic' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    const antiKnight = screen.getByRole('button', { name: 'Anti-Knight' })
    expect(antiKnight).toHaveAttribute('aria-pressed', 'false')
    expect(antiKnight).toBeDisabled()
    // Accessible explanation text for why Anti-Knight is unavailable.
    expect(
      screen.getByText('Anti-Knight is available for 9×9 and 12×12 puzzles only.')
    ).toBeInTheDocument()
    // Difficulty is hidden for 4x4 as before.
    expect(screen.queryByText('Difficulty')).not.toBeInTheDocument()
  })

  it('keeps Anti-Knight selectable for 6x6-disabled and 12x12-enabled sizes', async () => {
    const user = userEvent.setup()
    render(<GameSetup onStartGame={vi.fn()} />)

    await user.click(screen.getByRole('button', { name: '6×6' }))
    expect(screen.getByRole('button', { name: 'Anti-Knight' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: '12×12' }))
    expect(screen.getByRole('button', { name: 'Anti-Knight' })).not.toBeDisabled()
  })

  it('passes anti_knight as the third argument only when selected', async () => {
    const user = userEvent.setup()
    const onStartGame = vi.fn()
    render(<GameSetup onStartGame={onStartGame} />)

    await user.click(screen.getByRole('button', { name: '12×12' }))
    await user.click(screen.getByRole('button', { name: 'Hard' }))
    await user.click(screen.getByRole('button', { name: 'Anti-Knight' }))
    await user.click(screen.getByRole('button', { name: 'Start Game' }))

    expect(onStartGame).toHaveBeenCalledWith(12, 'hard', 'anti_knight')
  })

  it('disables Start and shows a status with Cancel while generating', async () => {
    const user = userEvent.setup()
    const onCancelGeneration = vi.fn()
    render(
      <GameSetup
        onStartGame={vi.fn()}
        generationStatus="generating"
        onCancelGeneration={onCancelGeneration}
      />
    )

    expect(screen.getByRole('button', { name: 'Start Game' })).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent(/Generating your puzzle/)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancelGeneration).toHaveBeenCalledTimes(1)
  })

  it('shows a recoverable error with Retry and Cancel', async () => {
    const user = userEvent.setup()
    const onRetryGeneration = vi.fn()
    const onCancelGeneration = vi.fn()
    render(
      <GameSetup
        onStartGame={vi.fn()}
        generationStatus="error"
        generationError={{
          message: 'Puzzle generation failed. Please try again.',
          retryable: true,
        }}
        onRetryGeneration={onRetryGeneration}
        onCancelGeneration={onCancelGeneration}
      />
    )

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Puzzle generation failed. Please try again.'
    )
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetryGeneration).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancelGeneration).toHaveBeenCalledTimes(1)
    // Start stays usable so the user can change options instead.
    expect(screen.getByRole('button', { name: 'Start Game' })).not.toBeDisabled()
  })

  it('offers Retry after a cancellation', () => {
    const onRetryGeneration = vi.fn()
    render(
      <GameSetup
        onStartGame={vi.fn()}
        generationStatus="cancelled"
        onRetryGeneration={onRetryGeneration}
      />
    )

    expect(screen.getByRole('status')).toHaveTextContent(/Generation cancelled/)
    expect(
      screen.getByRole('button', { name: 'Retry' })
    ).toHaveTextContent('Retry')
  })
})
