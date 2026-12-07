import React, { useState, useEffect, useContext, createContext, useRef } from 'react';
import './App.css';
import { API_BASE } from './config';
const AuthContext = createContext();

// Color Theme
const C = {
  primary: '#ff6b4a',
  success: '#1dd1a1',
  danger: '#ff4757',
  bgDark: '#0f1419',
  bgSecondary: '#1a1f2e',
  bgTertiary: '#242d3d',
  textPrimary: '#f0f2f5',
  textSecondary: '#a8b5c1',
  border: '#3d4a5c',
};

// Auth Context
const AuthProvider = ({ children }) => {
  const [token, setToken] = useState(localStorage.getItem('token'));
  const [labourId, setLabourId] = useState(localStorage.getItem('labourId'));
  const [labourName, setLabourName] = useState(localStorage.getItem('labourName'));

  const login = (newToken, newLabourId, newLabourName) => {
    localStorage.setItem('token', newToken);
    localStorage.setItem('labourId', newLabourId);
    localStorage.setItem('labourName', newLabourName || '');
    setToken(newToken);
    setLabourId(newLabourId);
    setLabourName(newLabourName || '');
  };

  const logout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('labourId');
    localStorage.removeItem('labourName');
    setToken(null);
    setLabourId(null);
    setLabourName(null);
  };

  return (
    <AuthContext.Provider value={{ token, labourId, labourName, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
};

const useAuth = () => useContext(AuthContext);

// Full barcode from scanner/textbox (e.g. 317-3429-2526.00327.001.003)
// Scanners may insert spaces: "517 5429 2320.00327.001.004" → "517-5429-2320.00327.001.004"
const normalizeScanBarcode = (input) => {
  const value = (input || '').trim();
  if (!value) {
    throw new Error('Enter or scan a barcode');
  }

  const dotIndex = value.indexOf('.');
  if (dotIndex > 0) {
    const prefix = value
      .slice(0, dotIndex)
      .split(/[\s-]+/)
      .filter(Boolean)
      .join('-');
    return `${prefix}${value.slice(dotIndex)}`;
  }

  return value.split(/[\s-]+/).filter(Boolean).join('-');
};

// spScanningTempSave expects last 18 chars only (e.g. 2526.00327.001.003)
const getPurLotNoForSave = (barcode) => {
  const value = normalizeScanBarcode(barcode);
  return value.length <= 18 ? value : value.slice(-18);
};

const getField = (obj, ...keys) => {
  for (const key of keys) {
    if (obj?.[key] != null) return obj[key];
  }
  return undefined;
};

const getItemSpecId = (product) =>
  getField(product, 'itemSpecID', 'ItemSpecID', 'mastItemSpecID', 'MastItemSpecID', 'itemID', 'ItemID');

const getPurLotNo = (item) =>
  getField(item, 'purchaseLotNo', 'PurchaseLotNo', 'purLotNo', 'PurLotNo', 'purlotno', 'Purlotno');

const getScanRowId = (item) =>
  getField(item, 'id', 'ID', 'recID', 'RecID', 'scanTempID', 'ScanTempID', 'tempID', 'TempID');

const allowsPartialIssue = (item) => {
  const value = getField(item, 'allowPartialIssue', 'AllowPartialIssue');
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0') return false;
  }
  return false;
};

const getScanMetaStorageKey = (labourId) => `scanItemMeta_${labourId || 'default'}`;

const loadPersistedScanMeta = (labourId) => {
  try {
    const parsed = JSON.parse(localStorage.getItem(getScanMetaStorageKey(labourId)) || '{}');
    return new Map(Object.entries(parsed));
  } catch {
    return new Map();
  }
};

const persistScanMeta = (labourId, map) => {
  const payload = Object.fromEntries(map.entries());
  localStorage.setItem(getScanMetaStorageKey(labourId), JSON.stringify(payload));
};

const CONSUMPTION_LABEL = 'Consumption / Issue';

const resolveConsumptionLocId = (locations, configId) => {
  if (configId && Number(configId) > 0) return Number(configId);
  const match = locations.find((l) =>
    /consumption|issue|notional/i.test(l.storeloc || '')
  );
  return match?.recID ? Number(match.recID) : null;
};

const getLocName = (locations, locId) =>
  locations.find((l) => String(l.recID) === String(locId))?.storeloc || '-';

const getToLocLabel = (locations, toLoc, isConsumption) =>
  isConsumption ? CONSUMPTION_LABEL : getLocName(locations, toLoc);

const hasSavedScanSession = () => {
  const from = localStorage.getItem('scanFromLoc');
  if (!from) return false;
  if (localStorage.getItem('scanIsConsumption') === '1') return true;
  const to = localStorage.getItem('scanToLoc');
  return !!to && to !== '0';
};

const restoreScanSession = () => ({
  from: localStorage.getItem('scanFromLoc') || '',
  to: localStorage.getItem('scanToLoc') || '',
  isConsumption: localStorage.getItem('scanIsConsumption') === '1',
});

const DUPLICATE_BARCODE_MESSAGE = 'Duplicate Barcode scanned, Cannot Save';

const isDuplicateBarcodeError = (message) =>
  /duplicate barcode|same barcode cannot be scanned/i.test(message || '');

const hasDuplicatePurLot = (scans, purLotNoForSave, metaMap) => {
  if (!purLotNoForSave) return false;

  const normalized = getPurLotNoForSave(purLotNoForSave);
  return scans.some((item) => {
    const existingLot = getPurLotNo(item);
    if (existingLot && getPurLotNoForSave(existingLot) === normalized) return true;

    const rowId = getScanRowId(item);
    const cachedLot = rowId ? metaMap?.get(String(rowId))?.purLotNo : null;
    return cachedLot && getPurLotNoForSave(cachedLot) === normalized;
  });
};

// API
const API = {
  async login(loginId, password) {
    const res = await fetch(`${API_BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loginId, password }),
    });
    const result = await res.json();
    if (!res.ok || result.statusCode !== 1) {
      throw new Error(result.statusMessage || 'Login failed');
    }
    return result;
  },

  async getLocations(token) {
    const res = await fetch(`${API_BASE}/location`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error('Failed to fetch locations');
    return res.json();
  },

  async getLocationConfig(token) {
    const res = await fetch(`${API_BASE}/location/config`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return { consumptionStoreLocId: 0 };
    return res.json();
  },

  async getProduct(token, purLotNo, storeLocId) {
    const params = new URLSearchParams({
      purLotNo: normalizeScanBarcode(purLotNo),
      storeLocId: String(storeLocId),
    });
    const res = await fetch(`${API_BASE}/product?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const result = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = result.message || result.Message || 'Barcode Scan failed, please try again.';
      if (result.code === 'DUPLICATE' || isDuplicateBarcodeError(message)) {
        const err = new Error(message);
        err.isDuplicate = true;
        throw err;
      }
      throw new Error(message);
    }
    if (!getItemSpecId(result)) {
      throw new Error('Product not found for this barcode and location.');
    }
    return result;
  },

  async saveScan(token, data) {
    const res = await fetch(`${API_BASE}/scan/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(data),
    });
    const result = await res.json().catch(() => ({}));
    const statusMessage = result.statusMessage || result.StatusMessage;
    if (!res.ok || result.statusCode === 0 || result.StatusCode === 0) {
      throw new Error(statusMessage || 'Failed to save scan');
    }
    return result;
  },

  async removeScanItem(token, id) {
    const res = await fetch(`${API_BASE}/scan/item/${id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error('Failed to remove item');
    return res.json();
  },

  async updateScanQty(token, id, data) {
    const res = await fetch(`${API_BASE}/scan/item/${id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(data),
    });
    const result = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(result.statusMessage || 'Failed to update quantity');
    }
    return result;
  },

  async clearScans(token) {
    const res = await fetch(`${API_BASE}/scan/clear`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error('Failed to clear scans');
    return res.json();
  },

  async getScans(token) {
    const res = await fetch(`${API_BASE}/scan/items`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error('Failed to fetch scans');
    return res.json();
  },

  async confirmScans(token, data) {
    const res = await fetch(`${API_BASE}/scan/confirm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error('Failed to confirm scans');
    return res.json();
  },
};

const IconHome = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 10.5L12 3l9 7.5" />
    <path d="M5 9.5V20h14V9.5" />
  </svg>
);

const IconEdit = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
  </svg>
);

const IconTrash = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 6h18" />
    <path d="M8 6V4h8v2" />
    <path d="M19 6l-1 14H6L5 6" />
    <path d="M10 11v6" />
    <path d="M14 11v6" />
  </svg>
);

const IconUser = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="8" r="4" />
    <path d="M4 20c0-4 3.6-7 8-7s8 3 8 7" />
  </svg>
);

const IconLock = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="5" y="11" width="14" height="10" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </svg>
);

const DuplicateBarcodeAlert = ({ onClose }) => (
  <div className="dup-alert-overlay" role="dialog" aria-modal="true" aria-labelledby="dup-alert-title">
    <div className="dup-alert">
      <div className="dup-alert-icon" aria-hidden="true">⚠</div>
      <h2 id="dup-alert-title" className="dup-alert-title">
        <span className="dup-alert-x" aria-hidden="true">✕</span>
        Duplicate Barcode
      </h2>
      <p className="dup-alert-message">{DUPLICATE_BARCODE_MESSAGE}</p>
      <button type="button" className="dup-alert-btn" onClick={onClose}>
        OK
      </button>
    </div>
  </div>
);

const EditQtyModal = ({
  item,
  qty,
  editError,
  loading,
  onQtyChange,
  onSave,
  onCancel,
  eyebrow = 'Edit Item Quantity',
  saveLabel = 'Save',
  titleId = 'edit-qty-title',
  inputId = 'edit-qty-input',
}) => {
  const itemName = getField(item, 'itemSpecName', 'ItemSpecName') || 'Item';
  const stockQty = getField(item, 'stockQty', 'StockQty') ?? 0;

  return (
    <div className="edit-qty-overlay" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div className="edit-qty-modal">
        <p className="edit-qty-eyebrow">{eyebrow}</p>
        <h2 id={titleId} className="edit-qty-title">{itemName}</h2>

        <div className="edit-qty-stock-box">
          <span className="edit-qty-stock-label">Stock Available</span>
          <span className="edit-qty-stock-value">{stockQty}</span>
          <span className="edit-qty-stock-hint">Maximum you can enter</span>
        </div>

        <label className="edit-qty-field-label" htmlFor={inputId}>
          Enter Quantity:
        </label>
        <input
          id={inputId}
          type="number"
          className="edit-qty-input"
          value={qty}
          min="0"
          max={stockQty}
          step="any"
          disabled={loading}
          onChange={(e) => onQtyChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onSave();
            }
            if (e.key === 'Escape') onCancel();
          }}
          autoFocus
        />

        {editError && (
          <div className="edit-qty-error" role="alert">
            {editError}
          </div>
        )}

        <div className="edit-qty-actions">
          <button type="button" className="edit-qty-cancel" onClick={onCancel} disabled={loading}>
            Cancel
          </button>
          <button type="button" className="edit-qty-save" onClick={onSave} disabled={loading}>
            {loading ? 'Saving...' : saveLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

const AppHeader = ({
  title,
  subtitle,
  labourName,
  labourId,
  onHome,
  onLogout,
  showHome = true,
  showLogout = true,
  variant = 'default',
}) => {
  const displayName = labourName || (labourId ? `Employee ${labourId}` : null);

  return (
  <header className={`app-header${variant === 'login' ? ' app-header--login' : ''}`}>
    {variant !== 'login' && showHome && onHome && (
      <button
        type="button"
        className="app-header-icon-btn app-header-home"
        onClick={onHome}
        title="Home"
        aria-label="Home"
      >
        <IconHome />
      </button>
    )}
    <div className="app-header-brand">
      <h1 className="app-header-title">{title}</h1>
      {displayName && variant !== 'login' && (
        <p className="app-header-user">{displayName}</p>
      )}
      {subtitle && <p className="app-header-subtitle">{subtitle}</p>}
    </div>
    {variant !== 'login' && showLogout && onLogout && (
      <button type="button" className="app-header-logout" onClick={onLogout}>
        Logout
      </button>
    )}
  </header>
  );
};

const ScreenLayout = ({
  title,
  subtitle,
  labourName,
  labourId,
  children,
  bodyClassName = '',
  onHome,
  onLogout,
  showHome = true,
}) => (
  <div className="app-shell">
    <AppHeader
      title={title}
      subtitle={subtitle}
      labourName={labourName}
      labourId={labourId}
      onHome={onHome}
      onLogout={onLogout}
      showHome={showHome}
    />
    <div className="app-content">
      <div className={`screen-body ${bodyClassName}`.trim()}>
        {children}
      </div>
    </div>
  </div>
);

// LOGIN SCREEN
const LoginScreen = () => {
  const { login } = useAuth();
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (!loginId.trim() || !password) {
      setError('Username and password are required.');
      return;
    }

    setLoading(true);

    try {
      const result = await API.login(loginId.trim(), password);
      login(
        result.token,
        result.labourId,
        getField(result, 'labourName', 'LabourName')
      );
    } catch (err) {
      setError(err.message || 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="app-shell">
      <AppHeader title="AyushMES" subtitle="Stock Movement" variant="login" />
      <div className="app-content">
        <div className="screen-body login-screen">
        <div className="login-card">
          <div className="login-hero">
            <div className="login-rfid-icon" aria-hidden="true">
              <IconUser />
            </div>
            <span className="login-secure-badge">Secure Access</span>
            <p className="login-hero-text">
              Sign in with your username and password to continue
            </p>
          </div>

          <form className="login-form" onSubmit={handleSubmit}>
            <div className="login-field">
              <label className="login-label" htmlFor="login-id-input">
                Username
              </label>
              <div className="login-input-wrap">
                <span className="login-input-icon" aria-hidden="true">
                  <IconUser />
                </span>
                <input
                  id="login-id-input"
                  className="login-input"
                  type="text"
                  placeholder="Enter username"
                  value={loginId}
                  onChange={(e) => setLoginId(e.target.value)}
                  autoFocus
                  autoComplete="username"
                />
              </div>
            </div>

            <div className="login-field">
              <label className="login-label" htmlFor="password-input">
                Password
              </label>
              <div className="login-input-wrap">
                <span className="login-input-icon" aria-hidden="true">
                  <IconLock />
                </span>
                <input
                  id="password-input"
                  className="login-input"
                  type="password"
                  placeholder="Enter password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                />
              </div>
            </div>

            {error && (
              <div className="login-error" role="alert">
                <span aria-hidden="true">⚠</span>
                <span>{error}</span>
              </div>
            )}

            <button type="submit" className="login-submit" disabled={loading}>
              {loading ? 'Authenticating...' : 'Login'}
            </button>
          </form>
        </div>

        <p className="login-footer-note">Warehouse stock transfer module</p>
        </div>
      </div>
    </div>
  );
};

const getInitials = (name, id) => {
  if (name) {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  }
  return id ? String(id).slice(-2) : '?';
};

// DASHBOARD SCREEN
const DashboardScreen = ({ labourId, labourName, pendingCount = 0, onStartScanning, onNavigate, onLogout, ...layoutProps }) => {
  const displayName = labourName || `Employee ${labourId}`;
  const canResume = pendingCount > 0 && hasSavedScanSession();

  return (
    <ScreenLayout
      {...layoutProps}
      title={displayName}
      subtitle="Stock Movement"
      labourName={undefined}
      labourId={undefined}
      onLogout={onLogout}
      showHome={false}
      bodyClassName="dashboard-screen"
    >
        <div>
          <p className="dashboard-section-title">Quick Actions</p>
          <div className="dashboard-actions">
            <button
              type="button"
              className="dashboard-action-btn dashboard-action-btn--primary"
              onClick={onStartScanning}
            >
              <span className="dashboard-action-icon">📦</span>
              <span className="dashboard-action-text">
                <span className="dashboard-action-title">
                  {canResume ? 'Continue Scanning' : 'Start New Scanning'}
                  {canResume && (
                    <span className="dashboard-badge">{pendingCount}</span>
                  )}
                </span>
                <span className="dashboard-action-sub">
                  {canResume ? 'Resume where you left off' : 'Begin stock transfer scan'}
                </span>
              </span>
              <span className="dashboard-action-arrow" aria-hidden="true">›</span>
            </button>

            <button
              type="button"
              className="dashboard-action-btn dashboard-action-btn--secondary"
              onClick={() => onNavigate('confirmation')}
            >
              <span className="dashboard-action-icon">✓</span>
              <span className="dashboard-action-text">
                <span className="dashboard-action-title">
                  Confirm Scan Data
                  {pendingCount > 0 && (
                    <span className="dashboard-badge">{pendingCount}</span>
                  )}
                </span>
                <span className="dashboard-action-sub">Review and submit scans</span>
              </span>
              <span className="dashboard-action-arrow" aria-hidden="true">›</span>
            </button>

            <button
              type="button"
              className="dashboard-action-btn dashboard-action-btn--danger"
              onClick={() => onNavigate('clear')}
            >
              <span className="dashboard-action-icon">🗑</span>
              <span className="dashboard-action-text">
                <span className="dashboard-action-title">Clear Scan Data</span>
                <span className="dashboard-action-sub">Remove all pending scans</span>
              </span>
              <span className="dashboard-action-arrow" aria-hidden="true">›</span>
            </button>
          </div>
        </div>
    </ScreenLayout>
  );
};

// LOCATION SELECTION SCREEN
const LocationScreen = ({
  locations,
  consumptionLocId,
  onNavigate,
  onStartScan,
  labourName,
  labourId,
  ...layoutProps
}) => {
  const displayName = labourName || `Employee ${labourId}`;
  const [fromLoc, setFromLoc] = useState(locations[0]?.recID || '');
  const [toLoc, setToLoc] = useState('');
  const [isConsumption, setIsConsumption] = useState(false);
  const [error, setError] = useState('');

  const canStart = (() => {
    if (!fromLoc) return false;
    if (isConsumption) {
      return !consumptionLocId || String(fromLoc) !== String(consumptionLocId);
    }
    return !!toLoc && String(fromLoc) !== String(toLoc);
  })();

  const warehouseOptions = locations.filter(
    (loc) => String(loc.recID) !== String(fromLoc)
  );

  const handleFromChange = (value) => {
    setFromLoc(value);
    setError('');
    if (!isConsumption && toLoc && String(value) === String(toLoc)) {
      setToLoc('');
      setError('Transfer To was cleared — it cannot be the same as Transfer From.');
    }
  };

  const handleConsumptionToggle = () => {
    setIsConsumption((prev) => {
      const next = !prev;
      if (next) setToLoc('');
      return next;
    });
    setError('');
  };

  const handleToChange = (value) => {
    setIsConsumption(false);
    setToLoc(value);
    if (value && String(value) === String(fromLoc)) {
      setError('Transfer From and Transfer To cannot be the same location.');
      return;
    }
    setError('');
  };

  const handleStart = () => {
    if (!fromLoc) {
      setError('Transfer From must be selected.');
      return;
    }
    if (!isConsumption && !toLoc) {
      setError('Select a warehouse or choose Consumption / Issue.');
      return;
    }
    if (isConsumption && consumptionLocId && String(fromLoc) === String(consumptionLocId)) {
      setError('Transfer From and Consumption cannot be the same location.');
      return;
    }
    if (!isConsumption && String(fromLoc) === String(toLoc)) {
      setError('Transfer From and Transfer To cannot be the same location.');
      return;
    }
    setError('');
    const resolvedToLoc = isConsumption ? (consumptionLocId || 0) : toLoc;
    localStorage.setItem('scanFromLoc', fromLoc);
    localStorage.setItem('scanToLoc', String(resolvedToLoc));
    localStorage.setItem('scanIsConsumption', isConsumption ? '1' : '0');
    onStartScan(fromLoc, String(resolvedToLoc), isConsumption);
    onNavigate('scanning');
  };

  return (
    <ScreenLayout
      {...layoutProps}
      title={displayName}
      subtitle="Stock Movement"
      labourName={undefined}
      labourId={undefined}
    >
        <p className="dashboard-section-title">Select Locations</p>

        <div>
          <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: C.textPrimary, marginBottom: '8px' }}>
            Transfer From
          </label>
          <select
            value={fromLoc}
            onChange={(e) => handleFromChange(e.target.value)}
            style={{
              width: '100%',
              padding: '11px 13px',
              fontSize: '15px',
              border: `1.5px solid ${C.border}`,
              borderRadius: '6px',
              background: C.bgSecondary,
              color: C.textPrimary,
              fontFamily: 'inherit',
            }}
          >
            {locations.map((loc) => (
              <option key={loc.recID} value={loc.recID}>{loc.storeloc}</option>
            ))}
          </select>
        </div>

        <div>
          <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: C.textPrimary, marginBottom: '8px' }}>
            Transfer To
          </label>

          <button
            type="button"
            className={`location-option-card${isConsumption ? ' location-option-card--active' : ''}`}
            onClick={handleConsumptionToggle}
          >
            <span className="location-option-check">{isConsumption ? '☑' : '☐'}</span>
            <span className="location-option-label">{CONSUMPTION_LABEL}</span>
          </button>

          <p className="location-option-divider">Or</p>

          <select
            value={toLoc}
            onChange={(e) => handleToChange(e.target.value)}
            disabled={isConsumption}
            style={{
              width: '100%',
              padding: '11px 13px',
              fontSize: '15px',
              border: `1.5px solid ${toLoc && String(fromLoc) === String(toLoc) ? C.danger : C.border}`,
              borderRadius: '6px',
              background: isConsumption ? C.bgDark : C.bgSecondary,
              color: isConsumption ? C.textSecondary : C.textPrimary,
              fontFamily: 'inherit',
              opacity: isConsumption ? 0.55 : 1,
              cursor: isConsumption ? 'not-allowed' : 'pointer',
            }}
          >
            <option value="">-- Select --</option>
            {warehouseOptions.map((loc) => (
              <option key={loc.recID} value={loc.recID}>{loc.storeloc}</option>
            ))}
          </select>
        </div>

        {error && <div className="scan-error">⚠ {error}</div>}
        {!error && fromLoc && !isConsumption && !toLoc && (
          <div style={{ color: C.textSecondary, fontSize: '12px' }}>
            Select Consumption / Issue or choose a warehouse.
          </div>
        )}
        {!error && isConsumption && (
          <div style={{ color: C.textSecondary, fontSize: '12px' }}>
            Warehouse dropdown disabled — transfer will go to Consumption / Issue.
          </div>
        )}

        <div style={{ marginTop: 'auto' }}>
          <button
            type="button"
            onClick={handleStart}
            disabled={!canStart}
            className="scan-complete-btn"
            style={{ opacity: canStart ? 1 : 0.5, cursor: canStart ? 'pointer' : 'not-allowed' }}
          >
            Start Scanning
          </button>
        </div>
    </ScreenLayout>
  );
};

const confirmLeaveScan = (hasData) => {
  if (!hasData) return true;
  return window.confirm(
    'You have unsaved scan data. Are you sure you want to leave? Scanned items may be lost.'
  );
};

// SCANNING SCREEN
const ScanningScreen = ({ token, locations, fromLoc, toLoc, isConsumption, onNavigate, onScanAdd, onComplete, scans, labourId, ...layoutProps }) => {
  const [barcode, setBarcode] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [editingItem, setEditingItem] = useState(null);
  const [editQty, setEditQty] = useState('');
  const [editError, setEditError] = useState('');
  const [pendingScan, setPendingScan] = useState(null);
  const [scanQty, setScanQty] = useState('');
  const [scanQtyError, setScanQtyError] = useState('');
  const [showDuplicateAlert, setShowDuplicateAlert] = useState(false);
  const barcodeInputRef = useRef(null);
  const scanMetaRef = useRef(new Map());

  const saveScanMeta = (rowId, meta) => {
    if (!rowId || !meta?.itemSpecId || !meta?.purLotNo) return;
    scanMetaRef.current.set(String(rowId), meta);
    persistScanMeta(labourId, scanMetaRef.current);
  };

  const rememberScanMeta = (items, itemSpecId, purLotNo, itemName) => {
    if (!itemSpecId || !purLotNo) return;

    const normalizedLot = getPurLotNoForSave(purLotNo);
    const meta = { itemSpecId, purLotNo, itemName: itemName || '' };

    const byLot = items.find((item) => {
      const lot = getPurLotNo(item);
      return lot && getPurLotNoForSave(lot) === normalizedLot;
    });

    if (byLot) {
      const rowId = getScanRowId(byLot);
      if (rowId) {
        saveScanMeta(rowId, meta);
      }
      return;
    }

    const last = items[items.length - 1];
    const rowId = getScanRowId(last);
    if (rowId) {
      saveScanMeta(rowId, meta);
    }
  };

  const resolveScanItemRefs = (item) => {
    const rowId = String(getScanRowId(item) ?? '');
    const cached = scanMetaRef.current.get(rowId);

    return {
      itemSpecId: getItemSpecId(item) || cached?.itemSpecId || item?._cachedItemSpecId,
      purLotNo: getPurLotNo(item) || cached?.purLotNo || item?._cachedPurLotNo,
    };
  };

  useEffect(() => {
    if (!labourId) return;
    const persisted = loadPersistedScanMeta(labourId);
    persisted.forEach((value, key) => scanMetaRef.current.set(key, value));
  }, [labourId]);

  useEffect(() => {
    scans.forEach((item) => {
      const rowId = getScanRowId(item);
      const itemSpecId = getItemSpecId(item);
      const purLotNo = getPurLotNo(item);
      const itemName = getField(item, 'itemSpecName', 'ItemSpecName');
      if (rowId && itemSpecId && purLotNo) {
        saveScanMeta(rowId, { itemSpecId, purLotNo, itemName: itemName || '' });
      }
    });
  }, [scans, labourId]);

  useEffect(() => {
    if (!showDuplicateAlert) return undefined;

    const timer = window.setTimeout(() => {
      setShowDuplicateAlert(false);
      barcodeInputRef.current?.focus();
    }, 5000);

    return () => window.clearTimeout(timer);
  }, [showDuplicateAlert]);

  const performSaveScan = async ({ purLotNoForSave, resolvedItemSpecId, itemName, stockQty, transferQty }) => {
    await API.saveScan(token, {
      itemID: resolvedItemSpecId,
      purLotNo: purLotNoForSave,
      storeLocFromID: parseInt(fromLoc, 10),
      storeLocToID: parseInt(toLoc, 10) || 0,
      isConsumption,
      stockQty,
      transferQty,
    });

    const latest = await API.getScans(token);
    rememberScanMeta(latest, resolvedItemSpecId, purLotNoForSave, itemName);

    setBarcode('');
    onScanAdd();
    barcodeInputRef.current?.focus();
  };

  const processScan = async (e) => {
    e?.preventDefault();
    if (!barcode.trim() || loading || pendingScan || editingItem) return;

    setError('');
    setLoading(true);

    try {
      const value = normalizeScanBarcode(barcode);
      const purLotNoForSave = getPurLotNoForSave(value);

      if (hasDuplicatePurLot(scans, purLotNoForSave, scanMetaRef.current)) {
        showDuplicateBarcodePopup();
        return;
      }

      const prod = await API.getProduct(token, value, parseInt(fromLoc, 10));
      const stockQty = parseFloat(getField(prod, 'stockQty', 'StockQty') ?? 0);
      const resolvedItemSpecId = getItemSpecId(prod);
      const itemName = getField(prod, 'itemSpecName', 'ItemSpecName');

      if (!stockQty || stockQty <= 0) {
        const fromLocName = getLocName(locations, fromLoc);
        throw new Error(
          `No stock available for this barcode at ${fromLocName}. ` +
          'Check Transfer From location, or confirm if this stock was already transferred.'
        );
      }

      if (allowsPartialIssue(prod)) {
        setPendingScan({
          purLotNoForSave,
          resolvedItemSpecId,
          itemName,
          stockQty,
        });
        setScanQty(String(stockQty));
        setScanQtyError('');
        return;
      }

      await performSaveScan({
        purLotNoForSave,
        resolvedItemSpecId,
        itemName,
        stockQty,
        transferQty: stockQty,
      });
    } catch (err) {
      if (err.isDuplicate || isDuplicateBarcodeError(err.message)) {
        showDuplicateBarcodePopup();
      } else {
        setError(err.message || 'Barcode Scan failed, please try again.');
        barcodeInputRef.current?.select();
      }
    } finally {
      setLoading(false);
    }
  };

  const handleCancelScanQty = () => {
    setPendingScan(null);
    setScanQty('');
    setScanQtyError('');
    barcodeInputRef.current?.focus();
  };

  const handleSaveScanQty = async () => {
    if (!pendingScan) return;

    const { stockQty, purLotNoForSave, resolvedItemSpecId, itemName } = pendingScan;
    const nextQty = parseFloat(scanQty);

    if (!nextQty || nextQty <= 0) {
      setScanQtyError('Enter a valid quantity.');
      return;
    }

    if (nextQty > stockQty) {
      setScanQtyError('Quantity cannot exceed stock available.');
      return;
    }

    setLoading(true);
    setScanQtyError('');

    try {
      await performSaveScan({
        purLotNoForSave,
        resolvedItemSpecId,
        itemName,
        stockQty,
        transferQty: nextQty,
      });
      setPendingScan(null);
      setScanQty('');
    } catch (err) {
      if (err.isDuplicate || isDuplicateBarcodeError(err.message)) {
        setPendingScan(null);
        setScanQty('');
        showDuplicateBarcodePopup();
      } else {
        setScanQtyError(err.message || 'Failed to save scan.');
      }
    } finally {
      setLoading(false);
    }
  };

  const showDuplicateBarcodePopup = () => {
    setShowDuplicateAlert(true);
    setError('');
    setBarcode('');
    barcodeInputRef.current?.focus();
  };

  const handleCloseDuplicateAlert = () => {
    setShowDuplicateAlert(false);
    barcodeInputRef.current?.focus();
  };

  const handleCompleteScan = async () => {
    setError('');
    setLoading(true);
    try {
      const latest = await API.getScans(token);
      if (!latest.length) {
        setError('No scanned items to complete.');
        return;
      }
      onComplete();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleStartEdit = (item) => {
    const refs = resolveScanItemRefs(item);
    setEditingItem({
      ...item,
      _cachedItemSpecId: refs.itemSpecId,
      _cachedPurLotNo: refs.purLotNo,
    });
    setEditQty(String(getField(item, 'transferQty', 'TransferQty') ?? ''));
    setEditError('');
    setError('');
  };

  const handleCancelEdit = () => {
    setEditingItem(null);
    setEditQty('');
    setEditError('');
    barcodeInputRef.current?.focus();
  };

  const handleEditQtyChange = (value) => {
    setEditQty(value);
    setEditError('');
  };

  const handleSaveEdit = async () => {
    if (!editingItem) return;

    const stockQty = parseFloat(getField(editingItem, 'stockQty', 'StockQty') ?? 0);
    const nextQty = parseFloat(editQty);
    const itemId = getScanRowId(editingItem);

    if (!itemId) {
      setEditError('Scan row ID missing. Remove this row and scan again.');
      return;
    }

    if (!nextQty || nextQty <= 0) {
      setEditError('Enter a valid transfer quantity.');
      return;
    }
    if (nextQty > stockQty) {
      setEditError('Transfer quantity cannot be greater than stock quantity.');
      return;
    }

    setEditError('');
    setLoading(true);
    try {
      await API.updateScanQty(token, itemId, {
        itemID: Number(editingItem._cachedItemSpecId) || 0,
        purLotNo: editingItem._cachedPurLotNo || null,
        storeLocFromID: parseInt(fromLoc, 10),
        storeLocToID: parseInt(toLoc, 10) || 0,
        isConsumption,
        transferQty: nextQty,
      });
      setEditingItem(null);
      setEditQty('');
      onScanAdd();
      barcodeInputRef.current?.focus();
    } catch (err) {
      setEditError(err.message || 'Failed to update quantity.');
    } finally {
      setLoading(false);
    }
  };

  const handleRemove = async (itemId) => {
    const ok = window.confirm('Are you sure you want to remove this line item?');
    if (!ok) return;

    setError('');
    setLoading(true);
    try {
      await API.removeScanItem(token, itemId);
      scanMetaRef.current.delete(String(itemId));
      persistScanMeta(labourId, scanMetaRef.current);
      if (editingItem && String(getScanRowId(editingItem)) === String(itemId)) {
        handleCancelEdit();
      }
      onScanAdd();
      barcodeInputRef.current?.focus();
    } catch (err) {
      setError(err.message || 'Failed to remove item.');
    } finally {
      setLoading(false);
    }
  };

  const fromLocName = getLocName(locations, fromLoc);
  const toLocName = getToLocLabel(locations, toLoc, isConsumption);
  const totalQty = scans.reduce(
    (sum, item) => sum + (parseFloat(getField(item, 'transferQty', 'TransferQty')) || 0),
    0
  );
  const canComplete = scans.length > 0;

  return (
    <ScreenLayout
      title="Scanning"
      subtitle={`${fromLocName} → ${toLocName}`}
      bodyClassName="scan-screen"
      {...layoutProps}
    >
        <form className="scan-barcode-form" onSubmit={processScan}>
          <input
            ref={barcodeInputRef}
            className="scan-barcode-input"
            type="text"
            placeholder="Scan barcode — auto-saves to grid"
            value={barcode}
            onChange={(e) => setBarcode(e.target.value)}
            autoFocus
            autoComplete="off"
          />
          <button
            type="submit"
            className="scan-barcode-btn"
            disabled={loading || !barcode.trim() || !!pendingScan || !!editingItem}
          >
            {loading ? '...' : 'Scan'}
          </button>
        </form>

        <div className="scan-stats">
          <div className="scan-stat">
            <div className="scan-stat-label">Items</div>
            <div className="scan-stat-value">{scans.length}</div>
          </div>
          <div className="scan-stat">
            <div className="scan-stat-label">Qty</div>
            <div className="scan-stat-value">{totalQty}</div>
          </div>
        </div>

        {error && !showDuplicateAlert && (
          <div className="scan-error" role="alert">
            ⚠ {error}
          </div>
        )}

        <div className="scan-table-wrap">
          <table className="scan-table">
            <thead>
              <tr>
                <th>Item Name</th>
                <th>Stock</th>
                <th>Transfer</th>
                <th className="scan-table-actions-head" aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {scans.length === 0 ? (
                <tr>
                  <td colSpan={4}>
                    <div className="scan-table-empty">No items scanned yet</div>
                  </td>
                </tr>
              ) : (
                scans.map((item) => {
                  const itemId = getScanRowId(item);
                  const canEditQty = allowsPartialIssue(item);

                  return (
                    <tr key={itemId}>
                      <td>{getField(item, 'itemSpecName', 'ItemSpecName')}</td>
                      <td style={{ color: 'var(--text-secondary)' }}>
                        {getField(item, 'stockQty', 'StockQty')}
                      </td>
                      <td style={{ fontWeight: 600 }}>
                        {getField(item, 'transferQty', 'TransferQty')}
                      </td>
                      <td className="scan-table-actions">
                        {canEditQty && (
                          <button
                            type="button"
                            className="scan-icon-btn"
                            onClick={() => handleStartEdit(item)}
                            disabled={loading || !!editingItem}
                            title="Edit quantity"
                            aria-label="Edit quantity"
                          >
                            <IconEdit />
                          </button>
                        )}
                        <button
                          type="button"
                          className="scan-icon-btn scan-icon-btn--danger"
                          onClick={() => handleRemove(itemId)}
                          disabled={loading || !!editingItem}
                          title="Remove row"
                          aria-label="Remove row"
                        >
                          <IconTrash />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="scan-footer">
          <button
            type="button"
            className="scan-complete-btn"
            onClick={handleCompleteScan}
            disabled={loading || !canComplete || !!pendingScan}
          >
            Complete Scan
          </button>
        </div>

        {showDuplicateAlert && <DuplicateBarcodeAlert onClose={handleCloseDuplicateAlert} />}
        {pendingScan && (
          <EditQtyModal
            item={{
              itemSpecName: pendingScan.itemName,
              stockQty: pendingScan.stockQty,
            }}
            qty={scanQty}
            editError={scanQtyError}
            loading={loading}
            eyebrow="Enter Transfer Quantity"
            saveLabel="Add to Grid"
            titleId="scan-qty-title"
            inputId="scan-qty-input"
            onQtyChange={(value) => {
              setScanQty(value);
              setScanQtyError('');
            }}
            onSave={handleSaveScanQty}
            onCancel={handleCancelScanQty}
          />
        )}
        {editingItem && (
          <EditQtyModal
            item={editingItem}
            qty={editQty}
            editError={editError}
            loading={loading}
            onQtyChange={handleEditQtyChange}
            onSave={handleSaveEdit}
            onCancel={handleCancelEdit}
          />
        )}
    </ScreenLayout>
  );
};

// CONFIRMATION SCREEN
const ConfirmationScreen = ({ token, locations, fromLoc, toLoc, isConsumption, onNavigate, scans, onConfirm, onRefreshScans, ...layoutProps }) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const fromLocName = getLocName(locations, fromLoc);
  const toLocName = getToLocLabel(locations, toLoc, isConsumption);
  const totalQty = scans.reduce((sum, item) => sum + (parseFloat(getField(item, 'transferQty', 'TransferQty')) || 0), 0);

  const handleRemove = async (itemId) => {
    const ok = window.confirm('Are you sure you want to remove this Line Item?');
    if (!ok) return;

    setError('');
    setLoading(true);
    try {
      await API.removeScanItem(token, itemId);
      onRefreshScans();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async () => {
    setError('');
    setLoading(true);

    try {
      const result = await API.confirmScans(token, {
        storeLocFromID: parseInt(fromLoc, 10),
        storeLocToID: parseInt(toLoc, 10) || 0,
        isConsumption,
      });

      if (result.statusCode === 1) {
        onConfirm();
        onNavigate('dashboard');
      } else {
        setError(result.statusMessage || 'Failed');
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <ScreenLayout
      title="Confirm Scan"
      subtitle={`${fromLocName} → ${toLocName}`}
      {...layoutProps}
    >
        <div style={{
          background: `linear-gradient(135deg, rgba(255, 107, 74, 0.08) 0%, rgba(255, 107, 74, 0.01) 100%)`,
          border: `1px solid rgba(255, 107, 74, 0.15)`,
          borderRadius: '6px',
          padding: '14px 16px',
          marginBottom: '16px',
        }}>
          <div style={{ fontSize: '11px', color: C.primary, marginBottom: '6px', fontWeight: 700, letterSpacing: '0.5px' }}>
            SCAN SUMMARY
          </div>
          <div style={{ fontSize: '16px', fontWeight: 700, color: C.textPrimary }}>
            <span>{scans.length} items</span> • <span style={{ color: C.primary }}>Qty: {totalQty}</span>
          </div>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', maxHeight: '320px', border: `0.5px solid ${C.border}`, borderRadius: '8px' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
            <thead>
              <tr style={{ position: 'sticky', top: 0, background: C.bgSecondary, zIndex: 1 }}>
                <th style={{ padding: '8px 6px', fontSize: '11px', textAlign: 'left' }}>Item Name</th>
                <th style={{ padding: '8px 6px', fontSize: '11px', textAlign: 'right' }}>Stock</th>
                <th style={{ padding: '8px 6px', fontSize: '11px', textAlign: 'right' }}>Transfer</th>
                <th style={{ padding: '8px 6px', fontSize: '11px', textAlign: 'center', width: '70px' }}></th>
              </tr>
            </thead>
            <tbody>
              {scans.map((item) => (
                <tr key={getField(item, 'id', 'ID')} style={{ borderBottom: `0.5px solid ${C.border}` }}>
                  <td style={{ padding: '8px 6px' }}>{getField(item, 'itemSpecName', 'ItemSpecName')}</td>
                  <td style={{ padding: '8px 6px', textAlign: 'right', color: C.textSecondary }}>{getField(item, 'stockQty', 'StockQty')}</td>
                  <td style={{ padding: '8px 6px', textAlign: 'right', fontWeight: 500 }}>{getField(item, 'transferQty', 'TransferQty')}</td>
                  <td style={{ padding: '8px 4px', textAlign: 'center' }}>
                    <button
                      type="button"
                      onClick={() => handleRemove(getField(item, 'id', 'ID'))}
                      disabled={loading}
                      style={{
                        padding: '4px 8px',
                        fontSize: '11px',
                        background: C.danger,
                        color: 'white',
                        border: 'none',
                        borderRadius: '4px',
                        cursor: 'pointer',
                      }}
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {error && <div className="scan-error">⚠ {error}</div>}

        <div style={{ marginTop: 'auto' }}>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={loading || scans.length === 0}
            className="scan-complete-btn"
            style={{ opacity: loading || scans.length === 0 ? 0.6 : 1 }}
          >
            {loading ? 'Saving...' : 'Confirm & Save'}
          </button>
        </div>
    </ScreenLayout>
  );
};

// CLEAR SCREEN
const ClearScreen = ({ token, locations, fromLoc, toLoc, isConsumption, scans, onNavigate, onClear, ...layoutProps }) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const fromLocName = getLocName(locations, fromLoc);
  const toLocName = getToLocLabel(locations, toLoc, isConsumption);
  const totalQty = scans.reduce((sum, item) => sum + (parseFloat(getField(item, 'transferQty', 'TransferQty')) || 0), 0);

  const handleClear = async () => {
    const ok = window.confirm('Are you Sure you want to clear all data?');
    if (!ok) return;

    setLoading(true);
    setError('');
    try {
      await API.clearScans(token);
      onClear();
      onNavigate('dashboard');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <ScreenLayout
      title="Clear Scan Data"
      subtitle={`${fromLocName} → ${toLocName}`}
      {...layoutProps}
    >
        <div style={{
          background: `linear-gradient(135deg, rgba(255, 107, 74, 0.08) 0%, rgba(255, 107, 74, 0.01) 100%)`,
          border: `1px solid rgba(255, 107, 74, 0.15)`,
          borderRadius: '6px',
          padding: '12px 14px',
        }}>
          <div style={{ fontSize: '14px', fontWeight: 700, color: C.textPrimary }}>
            <span>{scans.length} items</span> • <span style={{ color: C.primary }}>Qty: {totalQty}</span>
          </div>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', border: `0.5px solid ${C.border}`, borderRadius: '8px', marginBottom: '16px' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
            <thead>
              <tr style={{ background: C.bgSecondary }}>
                <th style={{ padding: '8px 6px', textAlign: 'left' }}>Item Name</th>
                <th style={{ padding: '8px 6px', textAlign: 'right' }}>Stock</th>
                <th style={{ padding: '8px 6px', textAlign: 'right' }}>Transfer</th>
              </tr>
            </thead>
            <tbody>
              {scans.map((item) => (
                <tr key={getField(item, 'id', 'ID')} style={{ borderBottom: `0.5px solid ${C.border}` }}>
                  <td style={{ padding: '8px 6px' }}>{getField(item, 'itemSpecName', 'ItemSpecName')}</td>
                  <td style={{ padding: '8px 6px', textAlign: 'right', color: C.textSecondary }}>{getField(item, 'stockQty', 'StockQty')}</td>
                  <td style={{ padding: '8px 6px', textAlign: 'right' }}>{getField(item, 'transferQty', 'TransferQty')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {error && <div className="scan-error">⚠ {error}</div>}

        <div style={{ marginTop: 'auto' }}>
          <button
            type="button"
            onClick={handleClear}
            disabled={loading || scans.length === 0}
            className="scan-complete-btn"
            style={{
              background: 'var(--danger)',
              boxShadow: '0 4px 16px rgba(255, 71, 87, 0.28)',
              opacity: loading || scans.length === 0 ? 0.6 : 1,
            }}
          >
            {loading ? 'Clearing...' : 'Clear All Data'}
          </button>
        </div>
    </ScreenLayout>
  );
};

// MAIN APP
function App() {
  const { token, labourId, labourName, logout } = useAuth();
  const [screen, setScreen] = useState('login');
  const [locations, setLocations] = useState([]);
  const [fromLoc, setFromLoc] = useState(localStorage.getItem('scanFromLoc') || '');
  const [toLoc, setToLoc] = useState(localStorage.getItem('scanToLoc') || '');
  const [isConsumption, setIsConsumption] = useState(localStorage.getItem('scanIsConsumption') === '1');
  const [consumptionLocId, setConsumptionLocId] = useState(null);
  const [scans, setScans] = useState([]);

  const refreshScans = () => {
    if (!token) return;
    API.getScans(token).then(setScans).catch(console.error);
  };

  useEffect(() => {
    if (token) {
      Promise.all([API.getLocations(token), API.getLocationConfig(token)])
        .then(([locs, config]) => {
          setLocations(locs);
          setConsumptionLocId(resolveConsumptionLocId(locs, config.consumptionStoreLocId));
        })
        .catch(console.error);
      refreshScans();
      setScreen('dashboard');
    }
  }, [token]);

  const navigate = (s) => {
    if (s === 'dashboard' || s === 'confirmation' || s === 'clear') {
      refreshScans();
    }
    setScreen(s);
  };

  const handleStartScan = (from, to, consumption) => {
    setFromLoc(from);
    setToLoc(to);
    setIsConsumption(!!consumption);
  };

  const handleStartNewScanning = () => {
    if (scans.length > 0 && hasSavedScanSession()) {
      const session = restoreScanSession();
      setFromLoc(session.from);
      setToLoc(session.to);
      setIsConsumption(session.isConsumption);
      refreshScans();
      setScreen('scanning');
      return;
    }
    navigate('location');
  };

  const handleScanAdd = () => {
    refreshScans();
  };

  const handleComplete = () => {
    refreshScans();
    setScreen('confirmation');
  };

  const handleConfirm = () => {
    setScans([]);
  };

  const handleClear = () => {
    setScans([]);
  };

  const hasPendingScans = scans.length > 0;

  const goHome = () => {
    if (screen === 'scanning' && !confirmLeaveScan(hasPendingScans)) return;
    navigate('dashboard');
  };

  const handleLogout = () => {
    if (hasPendingScans && !confirmLeaveScan(true)) return;
    logout();
    setScreen('login');
  };

  const layoutNav = {
    onHome: goHome,
    onLogout: handleLogout,
    labourName,
    labourId,
  };

  return (
    <div className="app-page">
      {!token ? (
        <LoginScreen />
      ) : screen === 'dashboard' ? (
        <DashboardScreen labourId={labourId} labourName={labourName} pendingCount={scans.length} onStartScanning={handleStartNewScanning} onNavigate={navigate} onLogout={handleLogout} {...layoutNav} />
      ) : screen === 'location' ? (
        <LocationScreen locations={locations} consumptionLocId={consumptionLocId} onNavigate={navigate} onStartScan={handleStartScan} {...layoutNav} />
      ) : screen === 'scanning' ? (
        <ScanningScreen token={token} locations={locations} fromLoc={fromLoc} toLoc={toLoc} isConsumption={isConsumption} labourId={labourId} onNavigate={navigate} onScanAdd={handleScanAdd} onComplete={handleComplete} scans={scans} {...layoutNav} />
      ) : screen === 'confirmation' ? (
        <ConfirmationScreen token={token} locations={locations} fromLoc={fromLoc} toLoc={toLoc} isConsumption={isConsumption} onNavigate={navigate} scans={scans} onConfirm={handleConfirm} onRefreshScans={refreshScans} {...layoutNav} />
      ) : screen === 'clear' ? (
        <ClearScreen token={token} locations={locations} fromLoc={fromLoc} toLoc={toLoc} isConsumption={isConsumption} scans={scans} onNavigate={navigate} onClear={handleClear} {...layoutNav} />
      ) : (
        <DashboardScreen labourId={labourId} labourName={labourName} pendingCount={scans.length} onStartScanning={handleStartNewScanning} onNavigate={navigate} onLogout={handleLogout} {...layoutNav} />
      )}
    </div>
  );
}

export function RootApp() {
  return (
    <AuthProvider>
      <App />
    </AuthProvider>
  );
}
