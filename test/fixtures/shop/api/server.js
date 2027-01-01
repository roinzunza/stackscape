const stripe = process.env.STRIPE_SECRET_KEY;
export const checkout = () => fetch('https://api.stripe.com/v1/charges', { headers: { Authorization: stripe } });
