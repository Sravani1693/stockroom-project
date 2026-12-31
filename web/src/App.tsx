import { FormEvent, useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';

const LIVE_REFRESH_MS = 200;

type Staff = { id: string; name: string; email: string; role: 'VIEWER' | 'CENTRAL_STORE' };
type Product = {
  id: string;
  brand: string;
  category: string;
  name: string;
  ram: number | null;
  storage: number | null;
  colour: string | null;
  tracking: 'SERIAL' | 'QUANTITY';
  totalOnHand: number;
};
type StockLocation = { id: string; code: string; name: string; qty: number };
type StockResult = {
  product: Pick<Product, 'id' | 'brand' | 'category' | 'name' | 'tracking'>;
  sites: StockLocation[];
};
type PurchaseOrderLine = {
  id: string;
  orderedQty: number;
  receivedQty: number;
  openQty: number;
  product: Pick<Product, 'id' | 'brand' | 'category' | 'name' | 'tracking'>;
};
type PurchaseOrder = {
  id: string;
  supplierName: string;
  status: 'OPEN' | 'RECEIVED';
  site: Pick<StockLocation, 'id' | 'code' | 'name'>;
  lines: PurchaseOrderLine[];
};

async function readJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof body.error === 'string' ? body.error : 'Something went wrong. Please try again.';
    throw new Error(message);
  }
  return body as T;
}

type PurchaseOrdersViewProps = {
  staff: Staff;
  orders: PurchaseOrder[];
  loading: boolean;
  error: string;
  selectedOrderId: string;
  onSelectOrder: (id: string) => void;
  onReceiptSaved: (orderId: string, lineId: string, receivedQty: number, openQty: number) => void;
};

function serialLines(value: string): string[] {
  const lines = value.split(/\r?\n/).map((line) => line.trim());
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function PurchaseOrdersView({
  staff,
  orders,
  loading,
  error,
  selectedOrderId,
  onSelectOrder,
  onReceiptSaved,
}: PurchaseOrdersViewProps) {
  const selectedOrder = orders.find((order) => order.id === selectedOrderId);
  const [receivingLineId, setReceivingLineId] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [primarySerials, setPrimarySerials] = useState('');
  const [secondarySerials, setSecondarySerials] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [receiptError, setReceiptError] = useState('');
  const [receiptFieldError, setReceiptFieldError] = useState<'quantity' | 'serials' | null>(null);
  const [nativeInvalidFields, setNativeInvalidFields] = useState<string[]>([]);
  const [receiptNotice, setReceiptNotice] = useState('');
  const quantityRef = useRef<HTMLInputElement>(null);
  const serialsRef = useRef<HTMLTextAreaElement>(null);
  const receivingLine = selectedOrder?.lines.find((line) => line.id === receivingLineId);
  const isCentralStore = staff.role === 'CENTRAL_STORE';

  useEffect(() => {
    setReceivingLineId('');
    setQuantity('1');
    setPrimarySerials('');
    setSecondarySerials('');
    setReceiptError('');
    setReceiptNotice('');
    setReceiptFieldError(null);
  }, [selectedOrderId]);

  function updateNativeInvalidField(field: HTMLInputElement | HTMLTextAreaElement) {
    const invalid = field.matches(':user-invalid');
    setNativeInvalidFields((current) => invalid
      ? current.includes(field.id) ? current : [...current, field.id]
      : current.filter((id) => id !== field.id));
  }

  function showReceiptError(message: string, field: 'quantity' | 'serials') {
    setReceiptError(message);
    setReceiptFieldError(field);
    window.requestAnimationFrame(() => {
      if (field === 'quantity') quantityRef.current?.focus();
      else serialsRef.current?.focus();
    });
  }

  async function handleReceipt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!receivingLine || !selectedOrder) return;
    const receivedQty = Number(quantity);
    if (!Number.isSafeInteger(receivedQty) || receivedQty < 1 || receivedQty > receivingLine.openQty) {
      showReceiptError(`Enter a whole number from 1 to ${receivingLine.openQty}.`, 'quantity');
      return;
    }

    let units: { primary: string; secondary?: string }[] | undefined;
    if (receivingLine.product.tracking === 'SERIAL') {
      const primary = serialLines(primarySerials);
      const secondary = serialLines(secondarySerials);
      if (primary.some((serial) => !serial) || primary.length !== receivedQty) {
        showReceiptError(`Enter exactly ${receivedQty} primary serial${receivedQty === 1 ? '' : 's'}, one per line.`, 'serials');
        return;
      }
      if (secondary.length > receivedQty) {
        showReceiptError(`Enter no more than ${receivedQty} secondary IMEIs, in the same order as the primary serials.`, 'serials');
        return;
      }
      units = primary.map((serial, index) => ({
        primary: serial,
        ...(secondary[index] ? { secondary: secondary[index] } : {}),
      }));
    }

    setReceiptError('');
    setReceiptFieldError(null);
    setReceiptNotice('');
    setSubmitting(true);
    try {
      const response = await fetch('/api/v1/receipts', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          purchaseOrderLineId: receivingLine.id,
          quantity: receivedQty,
          ...(units ? { units } : {}),
        }),
      });
      const body = await response.json().catch(() => ({})) as {
        error?: string;
        openQty?: number;
        holds?: { value: string; reason: string }[];
        line?: { receivedQty: number; openQty: number };
      };
      if (!response.ok) {
        if (typeof body.openQty === 'number') {
          onReceiptSaved(selectedOrder.id, receivingLine.id, receivingLine.orderedQty - body.openQty, body.openQty);
        }
        const holdDetails = body.holds?.map((hold) => `${hold.value}: ${hold.reason}`).join(' · ');
        const message = [body.error ?? 'Could not save this receipt.', holdDetails].filter(Boolean).join(' — ');
        showReceiptError(message, body.error?.includes('serial') ? 'serials' : 'quantity');
        return;
      }
      if (!body.line) throw new Error('Receipt saved but the updated purchase-order line was not returned.');
      onReceiptSaved(selectedOrder.id, receivingLine.id, body.line.receivedQty, body.line.openQty);
      setReceiptNotice(`Received ${receivedQty} ${receivedQty === 1 ? 'unit' : 'units'}. ${body.line.openQty} still open on this line.`);
      setQuantity('1');
      setPrimarySerials('');
      setSecondarySerials('');
      setNativeInvalidFields([]);
      if (body.line.openQty === 0) setReceivingLineId('');
    } catch (submitError) {
      showReceiptError(submitError instanceof Error ? submitError.message : 'Could not save this receipt.', 'quantity');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="purchase-orders-page" aria-labelledby="purchase-orders-title">
      <div className="page-heading">
        <div>
          <div className="eyebrow">ZENMARK DIGITAL</div>
          <h1 id="purchase-orders-title">Purchase orders</h1>
          <p>Receive supplier deliveries and see what remains open on each order.</p>
        </div>
        <div className="summary-chip"><span className="summary-icon" aria-hidden="true">↙</span><span><strong>{orders.length}</strong><small>orders shown</small></span></div>
      </div>

      {error && <p className="inline-error" role="alert">{error}</p>}
      <div className="purchase-order-layout">
        <section className="panel purchase-order-list" aria-labelledby="purchase-order-list-title">
          <div className="panel-header">
            <div><h2 id="purchase-order-list-title">Order list</h2><p>Select an order to review its lines.</p></div>
            <span className="panel-count">{loading ? '…' : orders.length}</span>
          </div>
          <div className="purchase-order-items">
            {loading && orders.length === 0 && <p className="list-message">Loading purchase orders…</p>}
            {!loading && !error && orders.length === 0 && <p className="list-message">No purchase orders to show yet.</p>}
            {orders.map((order) => {
              const openLines = order.lines.filter((line) => line.openQty > 0).length;
              return (
                <button
                  type="button"
                  key={order.id}
                  className={'purchase-order-row' + (selectedOrderId === order.id ? ' selected' : '')}
                  onClick={() => onSelectOrder(order.id)}
                  aria-pressed={selectedOrderId === order.id}
                >
                  <span className="po-row-copy">
                    <strong>{order.supplierName}</strong>
                    <small>{order.site.code} · {order.site.name} · PO-{order.id.slice(-6).toUpperCase()}</small>
                  </span>
                  <span className={'po-status' + (order.status === 'RECEIVED' ? ' complete' : '')}>
                    {openLines === 0 ? 'Received' : `${openLines} open ${openLines === 1 ? 'line' : 'lines'}`}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="panel-footer">Purchase orders and receiving are scoped to Zenmark Digital.</div>
        </section>

        <section className="panel purchase-order-detail" aria-labelledby="purchase-order-detail-title">
          {!selectedOrder && (
            <div className="empty-stock">
              <span className="empty-mark" aria-hidden="true">↙</span>
              <h2 id="purchase-order-detail-title">Select a purchase order</h2>
              <p>Choose an order from the list to see ordered, received, and open quantities.</p>
            </div>
          )}
          {selectedOrder && (
            <>
              <div className="panel-header po-detail-header">
                <div>
                  <div className="eyebrow">PO-{selectedOrder.id.slice(-6).toUpperCase()} · {selectedOrder.site.code}</div>
                  <h2 id="purchase-order-detail-title">{selectedOrder.supplierName}</h2>
                  <p>{selectedOrder.site.name} · {selectedOrder.status === 'RECEIVED' ? 'Fully received' : 'Receiving in progress'}</p>
                </div>
                <span className={'po-status' + (selectedOrder.status === 'RECEIVED' ? ' complete' : '')}>{selectedOrder.status === 'RECEIVED' ? 'Received' : 'Open'}</span>
              </div>
              <div className="po-table-wrap" tabIndex={0} role="region" aria-labelledby="po-lines-caption">
                <table className="po-lines-table">
                  <caption id="po-lines-caption" className="visually-hidden">Purchase order item quantities</caption>
                  <thead>
                    <tr>
                      <th scope="col">Item</th>
                      <th scope="col">Ordered</th>
                      <th scope="col">Received</th>
                      <th scope="col">Open</th>
                      {isCentralStore && <th scope="col">Action</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {selectedOrder.lines.map((line) => (
                      <tr key={line.id}>
                        <th scope="row" data-label="Item">
                          <span className="po-item-name">{line.product.name}</span>
                          <span className="po-item-meta">{line.product.brand} · {line.product.tracking === 'SERIAL' ? 'Serial tracked' : 'Quantity tracked'}</span>
                        </th>
                        <td data-label="Ordered">{line.orderedQty}</td>
                        <td data-label="Received">{line.receivedQty}</td>
                        <td data-label="Open"><strong className={line.openQty > 0 ? 'open-quantity' : 'closed-quantity'}>{line.openQty}</strong></td>
                        {isCentralStore && (
                          <td data-label="Action">
                            {line.openQty > 0 ? (
                              <button
                                className="inline-action-button"
                                type="button"
                                onClick={() => {
                                  setReceivingLineId(line.id);
                                  setQuantity('1');
                                  setPrimarySerials('');
                                  setSecondarySerials('');
                                  setReceiptError('');
                                  setReceiptNotice('');
                                  setReceiptFieldError(null);
                                }}
                              >
                                Receive units
                              </button>
                            ) : <span className="line-complete">Complete</span>}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {receiptNotice && <p className="receipt-notice" role="status">{receiptNotice}</p>}
              {receivingLine && isCentralStore && (
                <section className="receipt-editor" aria-labelledby="receipt-form-title">
                  <div className="receipt-editor-heading">
                    <div><h3 id="receipt-form-title">Receive {receivingLine.product.name}</h3><p>{receivingLine.openQty} still open · delivery to {selectedOrder.site.name}</p></div>
                    <button type="button" className="close-receipt-button" onClick={() => setReceivingLineId('')}>Cancel</button>
                  </div>
                  <form method="POST" action="/api/v1/receipts" onSubmit={handleReceipt} onInvalidCapture={(event) => updateNativeInvalidField(event.target as HTMLInputElement | HTMLTextAreaElement)} aria-labelledby="receipt-form-title">
                    <input type="hidden" name="purchaseOrderLineId" value={receivingLine.id} />
                    <div className="receipt-form-fields">
                      <div className="receipt-field">
                        <label htmlFor="receipt-quantity">Units received <span aria-hidden="true">*</span></label>
                        <input
                          ref={quantityRef}
                          id="receipt-quantity"
                          name="quantity"
                          type="number"
                          min="1"
                          max={receivingLine.openQty}
                          step="1"
                          value={quantity}
                          required
                          aria-invalid={receiptFieldError === 'quantity' || nativeInvalidFields.includes('receipt-quantity')}
                          aria-describedby={`receipt-quantity-hint${receiptFieldError === 'quantity' ? ' receipt-form-error' : ''}`}
                          onInput={(event) => {
                            setQuantity(event.currentTarget.value);
                            updateNativeInvalidField(event.currentTarget);
                            setReceiptError('');
                            setReceiptFieldError(null);
                          }}
                          onBlur={(event) => updateNativeInvalidField(event.currentTarget)}
                        />
                        <p id="receipt-quantity-hint" className="field-hint">Enter a whole number from 1 to {receivingLine.openQty}.</p>
                      </div>
                      {receivingLine.product.tracking === 'SERIAL' && (
                        <>
                          <div className="receipt-field receipt-field-wide">
                            <label htmlFor="receipt-primary-serials">Primary serials / IMEI 1 <span aria-hidden="true">*</span></label>
                            <p id="receipt-primary-hint" className="field-hint">Scan or paste one primary serial per unit, one per line.</p>
                            <textarea
                              ref={serialsRef}
                              id="receipt-primary-serials"
                              name="primarySerials"
                              rows={Math.min(Math.max(Number(quantity) || 1, 2), 5)}
                              value={primarySerials}
                              required
                              autoCapitalize="characters"
                              spellCheck={false}
                              aria-invalid={receiptFieldError === 'serials' || nativeInvalidFields.includes('receipt-primary-serials')}
                              aria-describedby={`receipt-primary-hint${receiptFieldError === 'serials' ? ' receipt-form-error' : ''}`}
                              onInput={(event) => {
                                setPrimarySerials(event.currentTarget.value);
                                updateNativeInvalidField(event.currentTarget);
                                setReceiptError('');
                                setReceiptFieldError(null);
                              }}
                              onBlur={(event) => updateNativeInvalidField(event.currentTarget)}
                            />
                          </div>
                          {receivingLine.product.category.toLowerCase() === 'mobile' && (
                            <div className="receipt-field receipt-field-wide">
                              <label htmlFor="receipt-secondary-serials">Secondary IMEIs (if present)</label>
                              <p id="receipt-secondary-hint" className="field-hint">For dual-SIM phones, add IMEI 2 in the matching line. Leave a blank line for a single-SIM unit.</p>
                              <textarea
                                id="receipt-secondary-serials"
                                name="secondarySerials"
                                rows={Math.min(Math.max(Number(quantity) || 1, 2), 5)}
                                value={secondarySerials}
                                autoCapitalize="characters"
                                spellCheck={false}
                                aria-describedby="receipt-secondary-hint"
                                onInput={(event) => {
                                  setSecondarySerials(event.currentTarget.value);
                                  setReceiptError('');
                                  setReceiptFieldError(null);
                                }}
                              />
                            </div>
                          )}
                        </>
                      )}
                    </div>
                    {receiptError && <p className="receipt-error" id="receipt-form-error" role="alert">{receiptError}</p>}
                    <div className="receipt-form-footer">
                      <p>Each receipt is checked against the remaining ordered quantity before stock is updated.</p>
                      <button className="primary-button receipt-submit" type="submit" disabled={submitting}>
                        {submitting ? 'Saving receipt…' : 'Save receipt'}
                      </button>
                    </div>
                  </form>
                </section>
              )}
              {!isCentralStore && <div className="read-only-note">View only · Central Store staff record receipts.</div>}
            </>
          )}
        </section>
      </div>
    </section>
  );
}

function App() {
  const [staff, setStaff] = useState<Staff | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);
  const [search, setSearch] = useState('');
  const [products, setProducts] = useState<Product[]>([]);
  const [productsLoading, setProductsLoading] = useState(false);
  const [productsError, setProductsError] = useState('');
  const [activeSection, setActiveSection] = useState<'inventory' | 'purchase-orders'>('inventory');
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrder[]>([]);
  const [purchaseOrdersLoading, setPurchaseOrdersLoading] = useState(false);
  const [purchaseOrdersError, setPurchaseOrdersError] = useState('');
  const [selectedOrderId, setSelectedOrderId] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [stock, setStock] = useState<StockResult | null>(null);
  const [stockLoading, setStockLoading] = useState(false);
  const [stockError, setStockError] = useState('');
  const [stockRevision, setStockRevision] = useState(0); // goes up when the server says stock changed
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/api/v1/auth/me', { credentials: 'same-origin' })
      .then((response) => response.ok ? response.json() : null)
      .then((body: { staff?: Staff } | null) => { if (active) setStaff(body?.staff ?? null); })
      .catch(() => { if (active) setStaff(null); })
      .finally(() => { if (active) setCheckingSession(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!staff) return;
    const socket = io();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A burst of movements causes one refetch, not one per movement.
    const refreshSoon = () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        setStockRevision((current) => current + 1);
      }, LIVE_REFRESH_MS);
    };
    socket.on('stock:changed', refreshSoon);
    // Also refetch on every (re)connection, to pick up movements made while disconnected.
    socket.on('connect', refreshSoon);
    return () => {
      clearTimeout(timer);
      socket.disconnect();
    };
  }, [staff]);

  useEffect(() => {
    if (!staff) return;
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (search.trim()) params.set('search', search.trim());
    setProductsLoading(true);
    setProductsError('');
    fetch('/api/v1/products?' + params.toString(), { credentials: 'same-origin', signal: controller.signal })
      .then(readJson<{ products: Product[] }>)
      .then((body) => {
        setProducts(body.products);
        setSelectedId((current) => body.products.some((product) => product.id === current)
          ? current
          : body.products[0]?.id ?? '');
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setProductsError(error instanceof Error ? error.message : 'Could not load products.');
        setProducts([]);
      })
      .finally(() => { if (!controller.signal.aborted) setProductsLoading(false); });
    return () => controller.abort();
  }, [staff, search, stockRevision]);

  useEffect(() => {
    if (!staff || !selectedId) {
      setStock(null);
      setStockError('');
      return;
    }
    const controller = new AbortController();
    // A live refresh of the item already on screen keeps its figures visible while it loads.
    if (stock?.product.id !== selectedId) setStockLoading(true);
    setStockError('');
    fetch('/api/v1/stock?productId=' + encodeURIComponent(selectedId), {
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then(readJson<StockResult>)
      .then(setStock)
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setStockError(error instanceof Error ? error.message : 'Could not load stock levels.');
        setStock(null);
      })
      .finally(() => { if (!controller.signal.aborted) setStockLoading(false); });
    return () => controller.abort();
  }, [staff, selectedId, stockRevision]);

  useEffect(() => {
    if (!staff) {
      setPurchaseOrders([]);
      setSelectedOrderId('');
      return;
    }
    const controller = new AbortController();
    setPurchaseOrdersLoading(true);
    setPurchaseOrdersError('');
    fetch('/api/v1/purchase-orders', { credentials: 'same-origin', signal: controller.signal })
      .then(readJson<{ purchaseOrders: PurchaseOrder[] }>)
      .then((body) => {
        setPurchaseOrders(body.purchaseOrders);
        setSelectedOrderId((current) => body.purchaseOrders.some((order) => order.id === current)
          ? current
          : body.purchaseOrders[0]?.id ?? '');
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setPurchaseOrdersError(error instanceof Error ? error.message : 'Could not load purchase orders.');
        setPurchaseOrders([]);
      })
      .finally(() => { if (!controller.signal.aborted) setPurchaseOrdersLoading(false); });
    return () => controller.abort();
  }, [staff]);

  function handleReceiptSaved(orderId: string, lineId: string, receivedQty: number, openQty: number) {
    setPurchaseOrders((current) => current.map((order) => {
      if (order.id !== orderId) return order;
      const lines = order.lines.map((line) => line.id === lineId ? { ...line, receivedQty, openQty } : line);
      return { ...order, lines, status: lines.every((line) => line.openQty === 0) ? 'RECEIVED' : 'OPEN' };
    }));
  }

  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoginError('');
    setLoggingIn(true);
    try {
      const response = await fetch('/api/v1/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const body = await readJson<{ staff: Staff }>(response);
      setStaff(body.staff);
      setPassword('');
    } catch (error) {
      setLoginError(error instanceof Error ? error.message : 'Could not sign in.');
    } finally {
      setLoggingIn(false);
    }
  }

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'same-origin' });
    } finally {
      setStaff(null);
      setActiveSection('inventory');
      setProducts([]);
      setPurchaseOrders([]);
      setSelectedOrderId('');
      setSelectedId('');
      setStock(null);
      setLoggingOut(false);
    }
  }

  if (checkingSession) {
    return <main className="loading-page"><span className="loader" aria-hidden="true" />Checking your session…</main>;
  }

  if (!staff) {
    return (
      <main className="login-page">
        <div className="login-shell">
          <a className="wordmark" href="/" aria-label="StockRoom home"><span className="wordmark-icon">S</span>StockRoom</a>
          <section className="login-card" aria-labelledby="login-title">
            <div className="eyebrow"><span className="status-dot" /> ZENMARK DIGITAL · STAGING</div>
            <h1 id="login-title">Welcome back</h1>
            <p className="login-subtitle">Sign in to view stock across your locations.</p>
            <form onSubmit={handleLogin} className="login-form">
              <label htmlFor="email">Work email</label>
              <input
                id="email"
                type="email"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="you@company.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
              />
              <label htmlFor="password">Password</label>
              <input
                id="password"
                type="password"
                autoComplete="current-password"
                placeholder="Enter your password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
              {loginError && <p className="form-error" role="alert">{loginError}</p>}
              <button className="primary-button login-button" type="submit" disabled={loggingIn}>
                {loggingIn ? 'Signing in…' : 'Sign in'} <span aria-hidden="true">→</span>
              </button>
            </form>
            <p className="login-footnote">Accounts are provisioned by your project team.</p>
          </section>
          <p className="page-footnote">StockRoom · Inventory visibility for every location</p>
        </div>
      </main>
    );
  }

  const selectedProduct = products.find((product) => product.id === selectedId);
  const locationCount = stock?.sites.length ?? 0;

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="wordmark" href="/" aria-label="StockRoom home"><span className="wordmark-icon">S</span>StockRoom</a>
        <nav className="section-nav" aria-label="Main sections">
          <button type="button" onClick={() => setActiveSection('inventory')} aria-pressed={activeSection === 'inventory'}>
            Stock overview
          </button>
          <button type="button" onClick={() => setActiveSection('purchase-orders')} aria-pressed={activeSection === 'purchase-orders'}>
            Purchase orders
          </button>
        </nav>
        <div className="topbar-right">
          <span className="environment-pill"><span className="status-dot" /> STAGING</span>
          <span className="user-name">{staff.name}</span>
          <button className="quiet-button" type="button" onClick={handleLogout} disabled={loggingOut}>
            {loggingOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </header>
      <main className="inventory-main">
        {activeSection === 'inventory' ? (
          <>
        <div className="page-heading">
          <div>
            <div className="eyebrow">ZENMARK DIGITAL</div>
            <h1>Stock overview</h1>
            <p>Search the catalog and see current quantities at each location.</p>
          </div>
          <div className="summary-chip"><span className="summary-icon">▦</span><span><strong>{products.length}</strong><small>products shown</small></span></div>
        </div>

        <section className="inventory-grid" aria-label="Inventory overview">
          <div className="catalog-panel panel">
            <div className="panel-header">
              <div><h2>Product catalog</h2><p>Search by product, brand, or category</p></div>
              <span className="panel-count">{productsLoading ? '…' : products.length}</span>
            </div>
            <label className="search-field">
              <span className="search-icon" aria-hidden="true">⌕</span>
              <span className="visually-hidden">Search products</span>
              <input
                type="search"
                placeholder="Try “Demo Phone”"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              {search && <button type="button" className="clear-search" onClick={() => setSearch('')} aria-label="Clear search">×</button>}
            </label>
            {productsError && <p className="inline-error" role="alert">{productsError}</p>}
            <div className="product-list" aria-live="polite">
              {productsLoading && products.length === 0 && <div className="list-message">Loading products…</div>}
              {!productsLoading && !productsError && products.length === 0 && <div className="list-message">No products found. Try a different search.</div>}
              {products.map((product) => (
                <button
                  type="button"
                  className={'product-row' + (selectedId === product.id ? ' selected' : '')}
                  key={product.id}
                  onClick={() => setSelectedId(product.id)}
                  aria-pressed={selectedId === product.id}
                >
                  <span className="product-symbol" aria-hidden="true">{product.category.toLowerCase().includes('mobile') ? '▣' : '◇'}</span>
                  <span className="product-copy"><strong>{product.name}</strong><small>{product.brand} · {product.category}</small></span>
                  <span className="product-total"><strong>{product.totalOnHand}</strong><small>units</small></span>
                </button>
              ))}
            </div>
            <div className="panel-footer">Read-only inventory · Data from PostgreSQL</div>
          </div>

          <section className="stock-panel panel" aria-labelledby="stock-title">
            <div className="panel-header stock-panel-header">
              <div><div className="eyebrow">LOCATION BREAKDOWN</div><h2 id="stock-title">Stock by location</h2></div>
              {locationCount > 0 && <span className="panel-count">{locationCount} locations</span>}
            </div>
            {stockError && <p className="inline-error" role="alert">{stockError}</p>}
            {stockLoading && <div className="stock-loading"><span className="loader" aria-hidden="true" />Loading stock…</div>}
            {!stockLoading && !stockError && selectedProduct && stock && (
              <>
                <div className="selected-product">
                  <span className="large-product-symbol" aria-hidden="true">▦</span>
                  <div><span className="product-category">{stock.product.category}</span><h3>{stock.product.name}</h3><p>{stock.product.brand} · {stock.product.tracking === 'SERIAL' ? 'Serial tracked' : 'Quantity tracked'}</p></div>
                  <div className="total-stock"><strong>{stock.sites.reduce((sum, site) => sum + site.qty, 0)}</strong><span>total units</span></div>
                </div>
                <div className="location-list">
                  {stock.sites.map((site) => (
                    <div className="location-row" key={site.id}>
                      <div className="location-name"><span className="location-code">{site.code}</span><div><strong>{site.name}</strong><small>{site.code === 'CS' ? 'Central location' : 'Store location'}</small></div></div>
                      <strong className="location-qty">{site.qty}</strong>
                    </div>
                  ))}
                  {stock.sites.length === 0 && <div className="list-message">No active locations yet.</div>}
                </div>
              </>
            )}
            {!stockLoading && !stockError && !selectedProduct && <div className="empty-stock"><span className="empty-mark">⌕</span><h3>Select a product</h3><p>Choose an item from the catalog to see its stock by location.</p></div>}
            <div className="panel-footer">Quantities are read directly from the stock balance table.</div>
          </section>
        </section>
        <footer className="inventory-footer"><span>StockRoom staging</span><span>Inventory data is for demonstration only</span></footer>
          </>
        ) : (
          <PurchaseOrdersView
            staff={staff}
            orders={purchaseOrders}
            loading={purchaseOrdersLoading}
            error={purchaseOrdersError}
            selectedOrderId={selectedOrderId}
            onSelectOrder={setSelectedOrderId}
            onReceiptSaved={handleReceiptSaved}
          />
        )}
      </main>
    </div>
  );
}

export default App;
