// Every web test runs React's act() environment: updates are flushed before the test reads them.
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// A test page counts as secure unless a test says otherwise: the HTTPS banner shows only where it
// is the subject.
Object.defineProperty(globalThis, 'isSecureContext', { value: true, configurable: true });
