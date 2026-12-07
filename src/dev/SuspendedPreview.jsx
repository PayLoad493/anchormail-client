// Development only: the suspended-account window with made-up data, shown at
// ?preview&suspended so it can be designed without a suspended account.
import { useState } from 'react';
import SuspendedScreen from '../components/SuspendedScreen';

const SUPPORT = 'support@anchormail.top';
const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();

export default function SuspendedPreview() {
  const [messages, setMessages] = useState([
    { id: 'old', folder: 'inbox', senderEmail: SUPPORT, body: 'An earlier conversation from before the suspension.', timestamp: minutesAgo(60 * 80) },
    { id: 'm1', folder: 'sent', recipient: SUPPORT, body: 'Hi, I think this is a mistake. I only emailed my own friends from this address.', timestamp: minutesAgo(190) },
    { id: 'm2', folder: 'inbox', senderEmail: SUPPORT, body: 'Hello, thanks for getting in touch. We are looking at the reports on your account and will reply within one working day.', timestamp: minutesAgo(95) },
  ]);

  // Like the real app: the message appears at once, the network takes a moment.
  const send = async (text) => {
    setMessages((current) => [...current, { id: `m${current.length + 1}`, folder: 'sent', recipient: SUPPORT, body: text, timestamp: new Date().toISOString() }]);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return { success: true };
  };

  return (
    <div className="app">
      <div className="page-content flex overflow-hidden">
        <SuspendedScreen
          suspension={{ id: 'S-4F2A9C', category: 'abuse', reason: 'Spam or abusive activity', since: minutesAgo(60 * 50), supportAddress: SUPPORT }}
          account={{ email: 'alex@anchormail.top' }}
          messages={messages}
          onSend={send}
          onRefresh={async () => {}}
          onUseAnotherAccount={() => {}}
          onQuit={() => {}}
        />
      </div>
    </div>
  );
}
