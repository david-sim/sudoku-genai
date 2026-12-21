import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { GameSetup } from '../components/GameSetup'
import { Difficulty, GridSize } from '../types'

function renderGameSetup(onStartGame: (size: GridSize, difficulty?: Difficulty) => void) {
  render(<GameSetup onStartGame={onStartGame} />)
}

afterEach(cleanup)

describe('GameSetup', () => {
  it('renders the existing grid sizes', () => {
    renderGameSetup(vi.fn())

    expect(screen.getByRole('button', { name: /4/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /6/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /9/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start Game' })).toBeInTheDocument()
  })

  it('hides the difficulty selector when a size below 9 is selected', async () => {
    const user = userEvent.setup()
    renderGameSetup(vi.fn())

    await user.click(screen.getByRole('button', { name: /4/ }))

    expect(screen.queryByText('Difficulty')).not.toBeInTheDocument()
  })

  it('shows the difficulty selector when the 9x9 size is selected', async () => {
    const user = userEvent.setup()
    renderGameSetup(vi.fn())

    await user.click(screen.getByRole('button', { name: /9/ }))

    expect(screen.getByText('Difficulty')).toBeInTheDocument()
  })

  it('calls onStartGame with the selected size and difficulty', async () => {
    const user = userEvent.setup()
    const onStartGame = vi.fn()
    renderGameSetup(onStartGame)

    await user.click(screen.getByRole('button', { name: /9/ }))
    await user.click(screen.getByRole('button', { name: 'Hard' }))
    await user.click(screen.getByRole('button', { name: 'Start Game' }))

    expect(onStartGame).toHaveBeenCalledWith(9, 'hard')
  })

  it('calls onStartGame without a difficulty for sizes below 9', async () => {
    const user = userEvent.setup()
    const onStartGame = vi.fn()
    renderGameSetup(onStartGame)

    await user.click(screen.getByRole('button', { name: /4/ }))
    await user.click(screen.getByRole('button', { name: 'Start Game' }))

    expect(onStartGame).toHaveBeenCalledWith(4)
  })
})
