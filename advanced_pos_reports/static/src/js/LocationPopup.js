/** @odoo-module **/
import { usePos } from "@point_of_sale/app/store/pos_hook";
import { Component, useState } from "@odoo/owl";
import { Dialog } from "@web/core/dialog/dialog";

import { useService } from "@web/core/utils/hooks";
import { AlertDialog } from "@web/core/confirmation_dialog/confirmation_dialog";
import { LocationSummaryReceiptScreen } from "./LocationReceiptPopup";

export class LocationSummaryPopup extends Component {

    static components = { Dialog };
    static template = 'LocationSummaryPopup';
    static props = {
            title: 'Location Summary',
            close: "Cancel",
        }
    setup() {
        super.setup();
        this.pos = usePos();
        this.orm = useService("orm");
        this.dialog = useService("dialog");
        this.state = useState({
            selected_value: ''
        });
    }
    async confirm() {

        var location = this.state.selected_value;
        if (location) {
            var locations = await this.orm.call('pos.config','get_location_summary', [this.pos.config.id, location]);
            if (locations.length) {
                await this.dialog.add(LocationSummaryReceiptScreen,
                    {title: 'Location Receipt',locations: locations, data: this.pos}
                  );
            }
            else {
                await this.dialog.add(AlertDialog, {
                    title: "No Data",
                    body: "No Data Available .",
                });
            }

        }
    }
}
