import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { ChatPage } from './features/chat-page/ChatPage'
import { ChatSessionProvider } from './features/chat-page/chat-session'
import { AuthBridge } from './features/auth/AuthBridge'
import { SignInPage, SignUpPage } from './features/auth/AuthPages'
import { RequireAuth } from './features/auth/guards'

// The developer console is loaded on demand so the chat page bundle stays as it was.
const DevConsole = lazy(() => import('./features/dev-console/DevConsole'))

export default function App() {
  return (
    <ChatSessionProvider>
      <AuthBridge />
      <Routes>
        <Route path="/sign-in/*" element={<SignInPage />} />
        <Route path="/sign-up/*" element={<SignUpPage />} />
        <Route path="/waitlist/*" element={<Navigate to="/sign-up" replace />} />
        <Route
          path="/"
          element={
            <RequireAuth>
              <ChatPage />
            </RequireAuth>
          }
        />
        <Route
          path="/dev/*"
          element={
            <RequireAuth role="developer">
              <Suspense fallback={null}>
                <DevConsole />
              </Suspense>
            </RequireAuth>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </ChatSessionProvider>
  )
}
