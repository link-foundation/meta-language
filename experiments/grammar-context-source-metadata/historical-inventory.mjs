// Retained inverse-model fixtures belong to their explicit original source profile.
import assert from 'node:assert/strict';
import {checkOutcomeInventory} from '../grammar-outcome-network/native-transport/wire/generate.mjs';

/** Validate the entire actual current profile before selecting its complete
 * frozen predecessor. Current wire publication retains every exact successor profile. */
export function projectHistoricalOutcomeInventory(inventory) {
  checkOutcomeInventory(inventory);
  const historical=structuredClone(inventory);
  if(historical.sourceViews.schemaVersion===5){
    assert.equal(historical.sourceViews.profile,'complete grammar search source succession 1');
    assert.equal(historical.sourceViews.predecessorView.schemaVersion,4);
    historical.sourceViews=historical.sourceViews.predecessorView;
  }
  if(historical.sourceViews.schemaVersion===4){
    assert.equal(historical.sourceViews.profile,'structured scalar codec source succession 1');
    assert.ok([1,2,3].includes(historical.sourceViews.predecessorView.schemaVersion));
    historical.sourceViews=historical.sourceViews.predecessorView;
  }
  if(historical.sourceViews.schemaVersion===3){
    assert.equal(historical.sourceViews.profile,'complete current grammar transport crate root source views 1');
    assert.ok([1,2].includes(historical.sourceViews.predecessorView.schemaVersion));
    historical.sourceViews=historical.sourceViews.predecessorView;
  }
  if(historical.sourceViews.schemaVersion===2){
    assert.equal(historical.sourceViews.profile,'complete current grammar context source views 1');
    assert.equal(historical.sourceViews.predecessorView.schemaVersion,1);
    historical.sourceViews=historical.sourceViews.predecessorView;
  }
  checkOutcomeInventory(historical);
  return historical;
}
