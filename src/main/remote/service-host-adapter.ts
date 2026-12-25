import type { Service } from '../service';
import type { RemoteHostApplication, RemoteHostEventHandlers } from './host-server';

export function createServiceHostAdapter(service: Service): RemoteHostApplication {
  return {
    isSignedOut: () => service.store.state.settings.signedOut === true,
    call: (method, params) => service.call(method, params),
    subscribe: (handlers: RemoteHostEventHandlers) => {
      service.store.on('changed', handlers.stateChanged);
      service.connections.on('changed', handlers.stateChanged);
      service.terminals.on('changed', handlers.stateChanged);
      service.terminals.on('work-update', handlers.workUpdated);
      service.terminals.on('data', handlers.terminalData);
    },
    logAuthenticationFailure: (details) =>
      service.logs.write('error', 'host.authentication.failed', details),
  };
}
