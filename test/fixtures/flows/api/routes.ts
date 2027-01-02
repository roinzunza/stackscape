import { lookup as find } from './store';
interface Input { id: number; enabled: boolean; token: string }
type Output = { orderId: number }
app.post('/orders', async (body: Input): Promise<Output> => {
  if (body.enabled) {
    await Promise.all([find(body.id), redis.get('secret-key')]);
    bus.publish('created', { orderId: body.id });
  } else {
    unknown.send(body.id);
  }
  return { orderId: body.id };
});
bus.subscribe('created', async event => {
  await prisma.order.create(event);
});
cron.schedule('0 * * * *', () => retry());
function retry() { retry(); }
app.get('/relay', async (req, res) => {
  const result = await fetch("http://worker/webhook", { method: "POST" });
  res.json(result);
});
