import type { ChatClient } from '../../api/types'
import type { Rating } from './AnswerBubble'

/**
 * Sends one thumbs rating for a finished answer. Returns false (and sends nothing) when the message id is not
 * known yet or the message was already rated. Errors are only logged: feedback never blocks the chat.
 */
export function submitRating(
  client: Pick<ChatClient, 'sendFeedback'>,
  sessionId: string,
  message: { messageId?: string; rating?: Rating },
  rating: Rating,
): boolean {
  if (!message.messageId || message.rating) return false
  client.sendFeedback({ session_id: sessionId, message_id: message.messageId, rating }).catch((err: unknown) => {
    console.warn('Feedback was not sent', err)
  })
  return true
}
