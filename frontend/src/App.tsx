import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthModal } from './components/AuthModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Navbar } from './components/Navbar';
import { AuthProvider } from './context/AuthContext';
import { ToastProvider } from './context/ToastContext';
import { UIModeProvider, useUIMode } from './context/UIModeContext';
import { AdminPage } from './pages/AdminPage';
import { BlockchainDetailsPage } from './pages/BlockchainDetailsPage';
import { CreateDealPage } from './pages/CreateDealPage';
import { DashboardPage } from './pages/DashboardPage';
import { DealRoomPage } from './pages/DealRoomPage';

function RootRoute() {
  const { isAdminMode } = useUIMode();
  return isAdminMode ? <AdminPage /> : <DashboardPage />;
}

export default function App() {
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <ToastProvider>
          <UIModeProvider>
            <AuthProvider>
              <div className="min-h-screen bg-slate-50/70 text-slate-900">
                <Navbar />
                <main>
                  <Routes>
                    <Route path="/" element={<RootRoute />} />
                    <Route path="/admin" element={<AdminPage />} />
                    <Route path="/dashboard" element={<DashboardPage />} />
                    <Route path="/create" element={<CreateDealPage />} />
                    <Route path="/deal/:id" element={<DealRoomPage />} />
                    <Route path="/blockchain" element={<BlockchainDetailsPage />} />
                    <Route path="/transparency" element={<Navigate to="/blockchain" replace />} />
                    <Route path="*" element={<Navigate to="/" replace />} />
                  </Routes>
                </main>
                <AuthModal />
              </div>
            </AuthProvider>
          </UIModeProvider>
        </ToastProvider>
      </BrowserRouter>
    </ErrorBoundary>
  );
}
