import { lazy, Suspense } from 'react'
import { useAuth } from '@clerk/react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { ChatPage } from './features/chat-page/ChatPage'
import { ChatSessionProvider } from './features/chat-page/chat-session'
import { AuthBridge } from './features/auth/AuthBridge'
import { SignInPage, SignUpPage } from './features/auth/AuthPages'
import IntroRoute from './features/intro/IntroPage'
import { RequireAuth } from './features/auth/guards'

// The developer console is loaded on demand so the chat page bundle stays as it was.
const DevConsole = lazy(() => import('./features/dev-console/DevConsole'))

/** Homepage: the intro page until a signed-in session is known (also while Clerk loads, so the public page never blanks), then the chat. */
function Home() {
  const { isLoaded, isSignedIn } = useAuth()
  if (!isLoaded || !isSignedIn) return <IntroRoute />
  return (
    <RequireAuth>
      <ChatPage />
    </RequireAuth>
  )
}

export default function App() {
  return (
    <ChatSessionProvider>
      <AuthBridge />
      <Routes>
        <Route path="/intro" element={<Navigate to="/" replace />} />
        <Route path="/sign-in/*" element={<SignInPage />} />
        <Route path="/sign-up/*" element={<SignUpPage />} />
        <Route path="/waitlist/*" element={<Navigate to="/sign-up" replace />} />
        <Route path="/" element={<Home />} />
        {/* demo only: synthetic data, no backend, so it is open in `npm run dev` and absent from the production build */}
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
