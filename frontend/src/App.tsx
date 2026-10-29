import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { ChatPage } from './features/chat-page/ChatPage'
import { ChatSessionProvider } from './features/chat-page/chat-session'

// The developer console is loaded on demand so the chat page bundle stays as it was.
const DevConsole = lazy(() => import('./features/dev-console/DevConsole'))

export default function App() {
  return (
    <ChatSessionProvider>
      <Routes>
        <Route path="/" element={<ChatPage />} />
        <Route
          path="/dev/*"
          element={
            <Suspense fallback={null}>
              <DevConsole />
            </Suspense>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </ChatSessionProvider>
  )
}
