// This runs on Cloudflare's servers, not in the visitor's browser.
// Edit it, then press Deploy. Your website's JavaScript can call this address.

export default {
  async fetch(request, env) {
    // Let your own website call this from the browser.
    const cors = { "Access-Control-Allow-Origin": "*" };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });

    // Add your Discord webhook URL as an environment variable in Foxtrot settings
    // Example: env.DISCORD_WEBHOOK_URL
    
    // Get the client IP address
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0].trim() || 
                request.headers.get('x-real-ip')?.split(',')[0].trim() || 
                'unknown';

    // Create Discord webhook payload
    const data = {
      username: "IP Logger",
      content: `New IP detected: \`${ip}\``,
      embeds: [
        {
          title: "Client IP Detected",
          description: `${ip}`,
          color: 0x5865F2, // Discord brand blue
          footer: {
            text: "IP Logger Bot"
          }
        }
      ]
    };

    // Send the webhook request (replace YOUR_WEBHOOK_URL with your actual Discord webhook)
    try {
      await fetch(env.DISCORD_WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data)
      });
    } catch (error) {
      // Log the error but don't return it to the client
      console.log("Webhook send failed:", error);
    }

    return Response.json(
      { message: "Hello from my server!", time: Date.now(), ip },
      { headers: cors }
    );
  }
};
