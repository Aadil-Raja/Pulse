/** @odoo-module **/
import { Component } from "@odoo/owl";

    export class LocationSummaryReceipt extends Component{

        static template = 'LocationSummaryReceipt';
        static props = {
            data:{ type: Object },
        }

        setup() {
            super.setup();
        }
    }
