// Test API response format
async function main() {
  const proxyWallet = '0xf444220e8d32f456c39b6b727e7bb5bc41d8c970'; // Gabagool
  const url = `https://data-api.polymarket.com/activity?user=${proxyWallet}&limit=3`;
  
  console.log('Fetching:', url);
  
  const res = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  
  console.log('Status:', res.status);
  
  const data = await res.json();
  console.log('\nRaw response (first item):');
  
  if (Array.isArray(data) && data.length > 0) {
    console.log(JSON.stringify(data[0], null, 2));
  } else if (data.value && Array.isArray(data.value) && data.value.length > 0) {
    console.log(JSON.stringify(data.value[0], null, 2));
  } else {
    console.log(JSON.stringify(data, null, 2));
  }
  
  process.exit(0);
}

main();
