import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { useEffect, useState } from 'react';
import api, { getStoredUser, clearSession, setSession, getToken } from './api/client';
import AdminLogin from './pages/admin/AdminLogin';
import AdminDashboard from './pages/admin/AdminDashboard';
import Users from './pages/admin/Users';
import CreateUser from './pages/admin/CreateUser';
import EditUser from './pages/admin/EditUser';
import MarketRates from './pages/admin/MarketRates';
import UpdateMarketRate from './pages/admin/UpdateMarketRate';
import Bookings from './pages/admin/Bookings';
import BookingDetail from './pages/admin/BookingDetail';
import BatchEntry from './pages/admin/BatchEntry';
import BatchEntryDateDetail from './pages/admin/BatchEntryDateDetail';
import BatchEntryManual from './pages/admin/BatchEntryManual';
import VehicleRentalResults from './pages/admin/VehicleRentalResults';
import AllBatchHistory from './pages/admin/AllBatchHistory';
import PerUserBatchHistory from './pages/admin/PerUserBatchHistory';
import TrackerControl from './pages/admin/TrackerControl';
import Logs from './pages/admin/Logs';
import DriverDashboard from './pages/driver/DriverDashboard';
import Vehicles from './pages/driver/Vehicles';
import VehicleForm from './pages/driver/VehicleForm';
import AddAdvance from './pages/driver/AddAdvance';
import Ledger from './pages/driver/Ledger';
import VehicleExpenses from './pages/driver/VehicleExpenses';
import Entries from './pages/driver/Entries';
import EntryGroupDetail from './pages/driver/EntryGroupDetail';
import Parties from './pages/driver/Parties';
import PartyForm from './pages/driver/PartyForm';
import PartyBatchDetail from './pages/driver/PartyBatchDetail';
import Reports from './pages/driver/Reports';
import RateSettings from './pages/driver/RateSettings';
import './styles/tracknow.css';

function App() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const token = getToken();
    const stored = getStoredUser();
    if (!token || !['admin', 'master_admin'].includes(stored?.role)) {
      clearSession();
      setLoading(false);
      return;
    }
    api
      .get('/auth/me')
      .then((res) => {
        const u = res.data?.user;
        if (['admin', 'master_admin'].includes(u?.role)) {
          setSession(token, u);
          setUser(u);
        } else {
          clearSession();
        }
      })
      .catch(() => clearSession())
      .finally(() => setLoading(false));
  }, []);

  const handleLogin = (_t, u) => setUser(u);
  const handleLogout = () => {
    clearSession();
    setUser(null);
  };

  if (loading) {
    return <div className="app-loading">Loading…</div>;
  }

  return (
    <BrowserRouter basename="/admin">
      <Routes>
        <Route
          path="/login"
          element={
            user ? (
              <Navigate to="/dashboard" replace />
            ) : (
              <AdminLogin onLogin={handleLogin} />
            )
          }
        />
        {user ? (
          <>
            <Route path="/" element={<Navigate to="/dashboard" replace />} />
            <Route path="/dashboard" element={<AdminDashboard onLogout={handleLogout} />} />
            <Route path="/users" element={<Users />} />
            <Route path="/users/create" element={<CreateUser />} />
            <Route path="/users/:userId/edit" element={<EditUser />} />
            <Route path="/bookings" element={<Bookings />} />
            <Route path="/bookings/:bookingId" element={<BookingDetail />} />
            <Route path="/market-rates" element={<MarketRates />} />
            <Route path="/market-rates/update" element={<UpdateMarketRate />} />
            <Route path="/batch-entry/manual" element={<BatchEntryManual />} />
            <Route path="/batch-entry/:date" element={<BatchEntryDateDetail />} />
            <Route path="/batch-entry" element={<BatchEntry />} />
            <Route path="/vehicle-rental/:sessionId" element={<VehicleRentalResults />} />
            <Route path="/batch-history" element={<AllBatchHistory />} />
            <Route path="/batch-history/user/:userId" element={<PerUserBatchHistory />} />
            <Route path="/tracker-control" element={<TrackerControl />} />
            <Route path="/logs" element={<Logs />} />
            <Route path="/driver/dashboard" element={<DriverDashboard />} />
            <Route path="/driver/vehicles" element={<Vehicles />} />
            <Route path="/driver/vehicles/new" element={<VehicleForm />} />
            <Route path="/driver/vehicles/:id/edit" element={<VehicleForm />} />
            <Route path="/driver/vehicles/:id/advance" element={<AddAdvance />} />
            <Route path="/driver/vehicles/:id/ledger" element={<Ledger />} />
            <Route path="/driver/vehicles/:id/expenses" element={<VehicleExpenses />} />
            <Route path="/driver/entries" element={<Entries />} />
            <Route path="/driver/entries/:date/:vehicleNumber" element={<EntryGroupDetail />} />
            <Route path="/driver/parties" element={<Parties />} />
            <Route path="/driver/parties/new" element={<PartyForm />} />
            <Route path="/driver/parties/batch/:batchId" element={<PartyBatchDetail />} />
            <Route path="/driver/parties/:id/edit" element={<PartyForm />} />
            <Route path="/driver/reports" element={<Reports />} />
            <Route path="/driver/rates" element={<RateSettings />} />
            <Route path="*" element={<Navigate to="/dashboard" replace />} />
          </>
        ) : (
          <Route path="*" element={<Navigate to="/login" replace />} />
        )}
      </Routes>
    </BrowserRouter>
  );
}

export default App;
